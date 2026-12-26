import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

if (process.platform !== 'win32') throw new Error('This integration test requires Windows Japanese IME');
const root = process.cwd();
assert(existsSync(join(root, 'out/nos-reader/x64/TbclSnapshotReader.exe')), 'Build the existing NoS reader first');
const dir = await mkdtemp(join(tmpdir(), 'tanuki-ng-reading-'));
const handlers = new Map(), sent = [];
let profile, allowSend = true;
globalThis.__ngReading = {
 root, get profile() { return profile; },
 send(pid, kind, fields) { if (!allowSend) return false; sent.push({pid, kind, fields}); return true; }
};
try {
 const result = await build({entryPoints:['src/main/heroSpeechBridge.ts'],bundle:true,platform:'node',format:'esm',write:false,
  define:{'import.meta.env.DEV':'false'},plugins:[{name:'host-only-mocks',setup(b){
   b.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'mock'}));
   b.onResolve({filter:/\.\/nosAddonLink$/},()=>({path:'link',namespace:'mock'}));
   b.onResolve({filter:/\.\/localStoneSpeech$/},()=>({path:'local',namespace:'mock'}));
   b.onLoad({filter:/.*/,namespace:'mock'},({path})=>({contents:path==='electron'
    ? 'export const app={getAppPath:()=>globalThis.__ngReading.root};'
    : path==='link' ? 'export const nosAddonLink={current:()=>globalThis.__ngReading.profile,endpoint:()=>1234,sendCommand:(...a)=>globalThis.__ngReading.send(...a)};'
    : 'export const localSpeechStatus=()=>({enabled:true}); export const localStoneWorker={idle(){},close(){}};'}));
  }}]});
 const file = join(dir,'bridge.mjs'); await writeFile(file,result.outputFiles[0].contents);
 const {registerHeroSpeechBridge} = await import(pathToFileURL(file));
 const context={pid:99,state:{mod:'NoS',nosAddonIds:['tanuki.bcl.roles'],gameState:2,isHost:false,players:[{id:1,isLocal:true},{id:2}]}};
 const close = registerHeroSpeechBridge({handle:(n,f)=>handlers.set(n,f),on:(n,f)=>handlers.set(n,f)},()=>context,id=>id===42);
 const session='a'.repeat(32), event={sender:{id:42}};
 let request=0;
 function arm(words) {
  request++; profile={session,unixMs:Date.now(),channels:{speech:[{playerId:1,kind:'ng',request,words,expires:Date.now()+1400}]}};
  handlers.get('NOS_HERO_SPEECH_STATE')(event);
 }
 const submit=(text,ev=event,player=1)=>handlers.get('NOS_NG_SPEECH_WORD')(ev,session,player,request,text);
 for(const [words,text,expected] of [
  [['とりにく'],'これは鶏肉です',true], [['鶏肉'],'これはとりにくです',true],
  [['醤油'],'これはしょうゆです',true], [['醤油'],'これはしょーゆです',true],
  [['しょーゆ'],'醤油の場合です',true], [['ジイル'],'ジールと申します',true],
  [['タスク'],'最後に残ったのはタスク',true], [['変身'],'変信',true],
  [['一日'],'今日は一日中タスクです',true],
  [['うた'],'そのうたがいい',true],
  [['歌声','うたごえ'],'そのウタゴエが好きです',true],
  [['一日'],'今日は一回だけです',false],
  [['とりにく'],'これは豚肉です',false], [['ジイル'],'ジルと申します',false],
  [['醤油'],'これは塩です',false],
  [['NGワード'],'これはエヌジーワードです',true],
  [['ＮＧワード'],'えぬじいわーどと言います',true],
  [['えぬじーわーど'],'NGワードと言います',true],
  [['NGワード'],'NGワードと言います',true],
  [['NGワード'],'エムジーワードと言います',false],
 ]) {
  arm(words); const before=sent.length;
  assert.equal(await submit(text),expected,`${JSON.stringify(words)} / synthetic transcript`);
  assert.equal(sent.length-before,expected?1:0);
  assert.equal(await submit(text),false,'same job never kills twice');
 }
 arm(['とりにく']); assert.equal(await submit('鶏肉',{sender:{id:9}}),false,'untrusted renderer rejected');
 assert.equal(await submit('鶏肉',event,2),false,'cannot recognize another desktop player');
 let pending=submit('鶏肉'); profile={...profile,session:'b'.repeat(32)};
 assert.equal(await pending,false,'session change during reading cancels the hit');
 arm(['とりにく']); pending=submit('鶏肉'); profile.channels.speech[0]={...profile.channels.speech[0],words:['ぶたにく']};
 assert.equal(await pending,false,'replacement word during reading cancels the hit');
 arm(['とりにく']); allowSend=false;
 assert.equal(await submit('鶏肉'),false,'failed delivery does not mark the NG word as handled');
 allowSend=true; assert.equal(await submit('鶏肉'),true,'next recognition can retry failed delivery');
 context.state.isHost=true;
 profile={session,unixMs:Date.now(),channels:{speech:Array.from({length:8},(_,i)=>({playerId:i+1,kind:'ng',request:500+i,words:['とりにく'],expires:Date.now()+10000}))}};
 const concurrent=await Promise.all(profile.channels.speech.map(job=>handlers.get('NOS_NG_SPEECH_WORD')(event,session,job.playerId,job.request,'鶏肉')));
 assert(concurrent.every(Boolean),'simultaneous speakers wait for a bounded converter slot instead of losing their NG hit');
 close();
 console.log('PASS real Windows Japanese reading through NG IPC: kanji/kana, long vowels, homophones, ownership, session/word changes, deduplication and failed-send retry');
} finally {
 delete globalThis.__ngReading;
 await rm(dir,{recursive:true,force:true});
}
