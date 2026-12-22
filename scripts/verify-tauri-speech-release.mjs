import assert from 'node:assert/strict';
import {readFile,readdir,stat,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {verifyTauriBase} from './verify-tauri-base.mjs';

const root=resolve(import.meta.dirname,'..');
const config=JSON.parse(await readFile(join(root,'src-tauri/tauri.conf.json'),'utf8'));
const base=await verifyTauriBase(root);
const setup=join(root,`dist-tauri/TanukiBCL-Tauri-Beta-Setup-${config.version}.exe`);
const archive='C:/Program Files/7-Zip/7z.exe';
const listing=execFileSync(archive,['l','-slt',setup],{encoding:'utf8',windowsHide:true,maxBuffer:2*1024*1024});
const names=listing.split(/\r?\n/).filter(s=>s.startsWith('Path = ')).map(s=>s.slice(7).replaceAll('\\','/'));
assert(names.includes('tanuki-bcl-tauri.exe'));
assert(names.includes('backend/rust-speech/model/am/final.mdl'),'Native speech model missing from installer');
assert(!names.some(p=>/node_modules|tanuki-node|TbclSnapshotReader|TbclSnrReader|\.deps\.json|\.runtimeconfig\.json/i.test(p)));
const digest=b=>createHash('sha256').update(b).digest('hex');
async function files(path){const entries=[];for(const item of await readdir(path,{withFileTypes:true})){const p=join(path,item.name);if(item.isDirectory())entries.push(...await files(p));else entries.push(p);}return entries;}
const resources=[];
for(const [source,destination] of Object.entries(config.bundle.resources)){
 const path=resolve(root,'src-tauri',source), info=await stat(path);
 for(const file of info.isDirectory()?await files(path):[path]){
  const target=(info.isDirectory()?join(destination,relative(path,file)):destination).replaceAll('\\','/');
  assert(names.includes(target),`Installer missing ${target}`);
  const original=await readFile(file);
  const packed=execFileSync(archive,['e','-so',setup,target],{windowsHide:true,maxBuffer:original.length+65536});
  assert.equal(digest(packed),digest(original),`Installer resource differs: ${target}`);
  resources.push({path:target,bytes:packed.length,sha256:digest(packed)});
 }
}
const executable=await readFile(join(root,'src-tauri/target/release/tanuki-bcl-tauri.exe'));
const packed=execFileSync(archive,['e','-so',setup,'tanuki-bcl-tauri.exe'],{windowsHide:true,maxBuffer:executable.length+65536});
// Tauri patches its documented bundle-kind marker from UNK to NSS when
// creating NSIS, then restores the build executable. All other bytes must match.
const normalized=Buffer.from(packed);
const plainMarker=Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');
const nsisMarker=Buffer.from('__TAURI_BUNDLE_TYPE_VAR_NSS');
if(!packed.equals(executable)){
 const at=executable.indexOf(plainMarker);
 assert(at>=0 && executable.indexOf(plainMarker,at+1)<0,'Expected one Tauri bundle marker');
 assert(packed.subarray(at,at+nsisMarker.length).equals(nsisMarker));
 plainMarker.copy(normalized,at);
}
assert.equal(digest(normalized),digest(executable));
const metadata=resources.find(r=>r.path==='backend/release-base.json');assert(metadata);
const source=JSON.parse(execFileSync(archive,['e','-so',setup,'backend/release-base.json'],{encoding:'utf8',windowsHide:true}));
assert.deepEqual(source,base);
const script=await readFile(join(root,'src-tauri/target/release/nsis/x64/installer.nsi'),'utf8');
assert(script.includes('!define BUNDLEID "work.kuretoshi.tanukibcl.tauri.beta"'));
assert(script.includes('!define INSTALLMODE "currentUser"'));
// Both updater generations must have a payload, and they must install the
// same executable/resources. Reject installer-only releases before publishing.
const updateFilename=`TanukiBCL-Tauri-Update-${config.version}.zip`;
const update=join(root,'dist-tauri',updateFilename);
const manifest=JSON.parse(execFileSync(archive,['e','-so',update,'update-manifest.json'],{encoding:'utf8',windowsHide:true,maxBuffer:1024*1024}));
assert.equal(manifest.schema,1);
assert.equal(manifest.product,config.identifier);
assert.equal(manifest.platform,'windows-x86_64');
assert.equal(manifest.version,config.version);
const expected=[{path:'tanuki-bcl-tauri.exe',bytes:packed.length,sha256:digest(packed)},...resources];
assert.equal(manifest.files.length,expected.length);
assert.equal(new Set(manifest.files.map(f=>f.path)).size,expected.length);
for(const file of expected){
 const entry=manifest.files.find(f=>f.path===file.path);assert(entry,`Update ZIP missing ${file.path}`);
 assert.equal(entry.size,file.bytes);assert.equal(entry.sha256,file.sha256);
}
const report={version:config.version,passed:true,baseCommit:base.commit,installerBytes:(await stat(setup)).size,installerSha256:digest(await readFile(setup)),executableSha256:digest(executable),packagedExecutableSha256:digest(packed),bundleMarker:'NSS',modelResources:resources.filter(r=>r.path.startsWith('backend/rust-speech/model/')).length,nodeRuntime:false,managedApplicationHelper:false,resources};
Object.assign(report,{updateFilename,updateBytes:(await stat(update)).size,updateSha256:digest(await readFile(update)),installerAndUpdateEquivalent:true});
await mkdir(join(root,'docs'),{recursive:true});
await writeFile(join(root,`docs/validation-tauri-${config.version.replace('-tauri-beta.','-beta')}.json`),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,resources:undefined}));
