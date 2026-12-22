// Exercises the real helper in a disposable, ordinary installation folder.
// No installed application, microphone, keyboard, mouse or window is used.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,rm,readdir,stat,realpath,symlink,unlink} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {writeUpdateZip} from './tauri-update-zip.mjs';
const root=resolve(import.meta.dirname,'..');const dir=join(root,'.tools/internal-update-3.2.75-beta2');await mkdir(dir,{recursive:true});
const fixture=join(dir,'owned-install');const zip=join(dir,'fixture.zip');
const bundled=process.argv[2]==='--installer';
const input=process.argv[2]?resolve(process.argv[bundled?3:2]):join(root,'src-tauri/target/debug/tanuki-bcl-tauri.exe');
const base=bundled?execFileSync('C:/Program Files/7-Zip/7z.exe',['e','-so',input,'tanuki-bcl-tauri.exe'],{windowsHide:true,maxBuffer:128*1024*1024}):await readFile(input);const next=Buffer.concat([base,Buffer.from('\nTanukiBCL owned update fixture\n')]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const version=JSON.parse(await readFile(join(root,'src-tauri/tauri.conf.json'),'utf8')).version;
const model=Buffer.alloc(65536,12);const config=Buffer.from('new configuration\n');const fresh=Buffer.from('new resource\n');
const env={...process.env,TANUKI_STARTUP_PROBE:'1',TANUKI_UPDATE_FIXTURE:'ack'};
const children=[];const observations=[];const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function json(path){try{return JSON.parse(await readFile(path,'utf8'));}catch{return null;}}
async function until(fn,label,ms=25000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await delay(40);}throw Error(`Timed out: ${label}`);}
function launch(args=[],extraEnv={}){
    const child=spawn(join(fixture,'tanuki-bcl-tauri.exe'),args,{cwd:fixture,env:{...env,...extraEnv},windowsHide:true,stdio:['ignore','ignore','pipe']});children.push(child);let trace='';child.stderr.on('data',b=>trace+=b.toString());
    child.exited=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>resolve({code,trace}));});return child;
}
async function cleanup(){
    for(const c of children)if(c.exitCode===null&&!c.killed){c.kill();await c.exited.catch(()=>{});}
    if(await stat(fixture).catch(()=>null)){
        assert.equal((await realpath(fixture)).toLowerCase(),fixture.toLowerCase());
        assert.equal(dirname(fixture),dir);assert.equal(fixture,join(root,'.tools/internal-update-3.2.75-beta2/owned-install'));
        // Retry only our disposable folder while loader/AV handles settle.
        await rm(fixture,{recursive:true,force:true,maxRetries:20,retryDelay:100});
    }
    await rm(zip,{force:true});children.length=0;
}
async function setup(kind='valid'){
    await cleanup();await mkdir(join(fixture,'backend'),{recursive:true});await writeFile(join(fixture,'tanuki-bcl-tauri.exe'),base);
    await writeFile(join(fixture,'backend/config.json'),'old configuration\n');await writeFile(join(fixture,'backend/model.bin'),model);
    await writeFile(join(fixture,'settings.json'),'preserved settings');await writeFile(join(fixture,'electron-sentinel.txt'),'preserved Electron');
    const entries=[{name:'tanuki-bcl-tauri.exe',bytes:next},{name:'backend/config.json',bytes:config},{name:'backend/model.bin',bytes:model},{name:'backend/new.txt',bytes:fresh}];
    const manifest={schema:1,product:'work.kuretoshi.tanukibcl.tauri.beta',platform:'windows-x86_64',version,files:entries.map(v=>({path:v.name,size:v.bytes.length,sha256:sha(v.bytes)}))};
    if(kind==='hash')manifest.files[1].sha256='0'.repeat(64);
    if(kind==='product')manifest.product='Electron';
    if(kind==='path')manifest.files[1].path='backend/../escape.txt';
    if(kind==='duplicate')manifest.files.push({...manifest.files[1],path:'backend/CONFIG.JSON'});
    await writeUpdateZip(zip,[{name:'update-manifest.json',bytes:Buffer.from(JSON.stringify(manifest))},...entries.map(v=>({...v,name:`payload/${v.name}`}))]);
    return {manifest,modelTime:(await stat(join(fixture,'backend/model.bin'))).mtimeMs};
}
async function pending(){const name=await json(join(fixture,'.tanuki-update-pending.json'));return name?join(fixture,name):null;}
async function state(){const stage=await pending();return stage?await json(join(stage,'state.json')):null;}
async function unchanged(){assert.equal(sha(await readFile(join(fixture,'tanuki-bcl-tauri.exe'))),sha(base));assert.equal(await readFile(join(fixture,'backend/config.json'),'utf8'),'old configuration\n');assert.equal(await readFile(join(fixture,'settings.json'),'utf8'),'preserved settings');assert.equal(await readFile(join(fixture,'electron-sentinel.txt'),'utf8'),'preserved Electron');}
async function waitHelperExit(stage){const ready=await json(join(stage,'ready.json'));if(ready?.pid){await until(async()=>{try{process.kill(ready.pid,0);return false;}catch{return true;}},'owned helper exit');}}
try{
    for(const kind of ['hash','product','path','duplicate']){
        await setup(kind);const result=await launch(['--probe-file-update',zip]).exited;assert.equal(result.code,2,result.trace);await unchanged();assert.equal(await pending(),null);
        assert(!(await readdir(fixture)).some(v=>v.startsWith('.tanuki-update-')));observations.push({case:`reject-${kind}`,passed:true});
    }
    await setup();const outside=join(dir,'owned-link-target');await mkdir(outside,{recursive:true});
    await writeFile(join(outside,'config.json'),'outside sentinel');
    const backend=join(fixture,'backend');assert.equal((await realpath(backend)).toLowerCase(),backend.toLowerCase());await rm(backend,{recursive:true});await symlink(outside,backend,'junction');
    try{const result=await launch(['--probe-file-update',zip]).exited;assert.equal(result.code,2,result.trace);assert.equal(await readFile(join(outside,'config.json'),'utf8'),'outside sentinel');assert.equal(sha(await readFile(join(fixture,'tanuki-bcl-tauri.exe'))),sha(base));assert.equal(await pending(),null);}
    finally{await unlink(backend);assert.equal(outside,join(root,'.tools/internal-update-3.2.75-beta2/owned-link-target'));await rm(outside,{recursive:true});}
    observations.push({case:'reject-junction-without-changing-linked-files',passed:true});
    const stable=await setup();const parent=launch(['--probe-file-update',zip]);const stage=await until(pending,'prepared update');
    const plan=await json(join(stage,'plan.json'));assert(plan);assert.equal(plan.changes.length,3);assert(!plan.changes.some(c=>c.new.path==='backend/model.bin'));
    assert.equal((await parent.exited).code,0);const complete=await until(async()=>{const s=await state();return s?.phase==='complete'?s:null;},'completed update');
    assert.equal(complete.percent,100);assert.equal(sha(await readFile(join(fixture,'tanuki-bcl-tauri.exe'))),sha(next));assert.equal(await readFile(join(fixture,'backend/config.json'),'utf8'),config.toString());assert.equal(await readFile(join(fixture,'backend/new.txt'),'utf8'),fresh.toString());
    assert.equal((await stat(join(fixture,'backend/model.bin'))).mtimeMs,stable.modelTime);assert.equal(await readFile(join(fixture,'settings.json'),'utf8'),'preserved settings');
    await waitHelperExit(stage);await delay(700);await launch().exited;assert.equal(await pending(),null);
    observations.push({case:'replace-and-restart-acknowledged',passed:true,changedFiles:3,unchangedModelCopied:false,settingsPreserved:true,cleanupVerified:true});
    await setup();await launch(['--probe-file-update',zip],{TANUKI_UPDATE_FIXTURE:'fail-start'}).exited;
    const rolled=await until(async()=>{const s=await state();return s?.phase==='rolled-back'?s:null;},'startup failure rollback');const rolledStage=await pending();await waitHelperExit(rolledStage);await unchanged();assert.equal(await stat(join(fixture,'backend/new.txt')).catch(()=>null),null);
    observations.push({case:'startup-failure-restores-old-version',passed:true,message:rolled.message});
    await delay(300);await setup();
    // Deny FILE_SHARE_DELETE on the second managed file. The executable was
    // already swapped; the helper must roll it back on the sharing violation.
    const locked=join(fixture,'backend/config.json');const lockCode=`$f=[IO.File]::Open('${locked.replaceAll("'","''")}',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);[Console]::WriteLine('locked');[Console]::ReadLine()|Out-Null;$f.Dispose()`;
    const locker=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',lockCode],{windowsHide:true,stdio:['pipe','pipe','pipe']});children.push(locker);locker.exited=new Promise(r=>locker.once('exit',code=>r({code})));await new Promise((r,j)=>{locker.stdout.once('data',r);locker.once('error',j);});
    await launch(['--probe-file-update',zip]).exited;const lockedState=await until(async()=>{const s=await state();return s?.phase==='rolled-back'?s:null;},'locked-file rollback');const lockedStage=await pending();await waitHelperExit(lockedStage);await unchanged();locker.stdin.end('\n');await locker.exited;
    observations.push({case:'file-in-use-rolls-back-earlier-swaps',passed:true,message:lockedState.message});
    await delay(300);await setup();await launch(['--probe-file-update',zip],{TANUKI_UPDATE_FIXTURE:'pause-apply'}).exited;
    const interruptedStage=await pending();await until(async()=>{const s=await state();return s?.phase==='applying'&&sha(await readFile(join(fixture,'tanuki-bcl-tauri.exe')))===sha(next);},'first file replaced');
    const ready=await json(join(interruptedStage,'ready.json'));assert(ready?.pid);assert(interruptedStage.startsWith(fixture+'\\')||interruptedStage.startsWith(fixture+'/'));
    process.kill(ready.pid);await waitHelperExit(interruptedStage);
    // A normal launch recovers the journal before initializing Tauri/audio.
    await launch().exited;const recovery=await until(async()=>{const s=await state();return s?.phase==='rolled-back'?s:null;},'interrupted update recovery');await unchanged();
    observations.push({case:'interrupted-transaction-recovers-on-launch',passed:true,message:recovery.message});
    await delay(800);
    const report={passed:true,version,executableSha256:sha(base),cases:observations,realFileReplacement:true,realChildRestart:true,visibleWindows:false,audioDevicesUsed:false,usesMouseOrKeyboard:false};
    await writeFile(join(dir,'helper-validation.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}finally{await delay(500);await cleanup();}
