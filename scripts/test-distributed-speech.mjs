import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'tanuki-distributed-speech-'));
async function load(entry, name, mocked = false) {
 const result = await build({entryPoints:[entry], bundle:true, platform:'node', format:'esm', write:false,
  define:{'import.meta.env.DEV':'false'}, plugins:mocked ? [{name:'mock-ipc',setup(b){
   b.onResolve({filter:/electron-bridge$/},()=>({path:'ipc',namespace:'mock'}));
   b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const ipcRenderer = globalThis.speechTestIpc;'}));
  }}] : []});
 const path=join(directory,name+'.mjs'); await writeFile(path,result.outputFiles[0].contents); return import(pathToFileURL(path));
}
const originalInterval=globalThis.setInterval, originalClear=globalThis.clearInterval, originalNow=Date.now;
try {
 const common=await load('src/common/HeroSpeech.ts','policy');
 const stoneSpeech=await load('src/common/VoiceStoneSpeech.ts','stone-policy');
 const stoneTokens=[{word:'えっと',conf:.9},{word:'猫',conf:.95},{word:'です',conf:1}];
 assert.equal(stoneSpeech.recognisedStoneWord(stoneTokens,true,8),'えっと猫です','the sentence prefix crosses token boundaries');
 assert.equal(stoneSpeech.recognisedStoneWord(stoneTokens,false,8),undefined,'partial recognition cannot petrify');
 assert.equal(stoneSpeech.recognisedStoneWord(undefined,true,8),undefined,'no fallback to full transcript');
 assert.equal(stoneSpeech.recognisedStoneWord([{word:'猫',conf:.1},{word:'犬',conf:'bad'}],true,8),undefined);
 assert(stoneSpeech.validStoneWord('インポスター',6)); assert(!stoneSpeech.validStoneWord('インポスター',5));
 assert(!stoneSpeech.validStoneWord('猫 犬',8)); assert(!stoneSpeech.validStoneWord('<猫>',8));
 for(const host of [false,true]) for(const platform of [undefined,'desktop','web','mobile']) {
  assert.equal(common.shouldRecogniseSpeech(true,host,platform),true);
  assert.equal(common.shouldRecogniseSpeech(false,host,platform),host && ['web','mobile'].includes(platform));
 }
 assert(common.heardForbiddenWord('イン ポスターだと思います',['いんぽすたー'],true));
 assert(!common.heardForbiddenWord('インポスター',['インポスター'],false),'partial text cannot kill');
 assert(!common.heardForbiddenWord('クルーメイト',['インポスター'],true));
 assert(common.heardForbiddenWord('ＴＡＳＫ',['task'],true));
 for (const text of ['エヌジーワード', 'えぬじいわーど', 'これはエヌ・ジー ワードです', 'Ｎ Ｇワード'])
  assert(common.heardForbiddenWord(text,['NGワード'],true),'NG initialism matches its spoken Japanese reading');
 assert(common.heardForbiddenWord('これはNGワードです',['えぬじーわーど'],true),'initialism reading matches in both directions');
 for (const text of ['エヌワード','エムジーワード','songワード'])
  assert(!common.heardForbiddenWord(text,['NGワード'],true),'different letters and English word suffixes never match NG');
 assert(!common.heardForbiddenWord('エヌジーワード',['NGワード'],false),'partial initialism result cannot kill');
 assert(common.heardForbiddenWord('ジールと申します',['ジイル'],true),'observed shared-model long vowel spelling still matches the spoken NG name');
 assert(common.heardForbiddenWord('ジイルと申します',['ジール'],true),'explicit vowel and prolonged mark match in either direction');
 assert(common.heardForbiddenWord('じーると申します',['ｼﾞｲﾙ'],true),'kana and width normalization preserve long vowels');
 for(const other of ['ジルと申します','ジエルと申します','ジュールと申します'])
  assert(!common.heardForbiddenWord(other,['ジイル'],true),'different pronunciation cannot cause an NG death');
 assert(!common.heardForbiddenWord('ジールと申します',['ジイル'],false),'a partial long vowel result cannot kill');
 assert(common.heardForbiddenWord('これは醤油です',['醤油'],true));
 assert(common.heardForbiddenWord('これはしょうゆです',['醤油','しょうゆ'],true),'explicit reading supports kanji/kana ASR spelling');
 assert(common.heardForbiddenWord('これはしょーゆです',['醤油','しょうゆ'],true),'soy sauce reading accepts a kana prolonged sound mark');
 assert(common.heardForbiddenWord('しょうゆの場合です',['しょーゆ'],true),'o-u and prolonged o match in either direction');
 assert(!common.heardForbiddenWord('これはしおです',['醤油','しょうゆ'],true),'a different condiment cannot cause an NG death');
 assert(!common.heardTransformation('ジール',['ジイル'],true),'long vowel correction is restricted to NG matching');
 assert(common.heardTransformation('蒸着',['蒸着','じょうちゃく'],true));
 assert(common.heardTransformation('ジョウ チャク',['蒸着','じょうちゃく'],false));
 for (const words of [['蒸着','じょうちゃく'],['蒸着'],['蒸着','ジョウチャク']]) {
  assert(common.heardTransformation('乗着！',words,true),'observed custom final homophone');
  assert(!common.heardTransformation('乗着',words,false),'partial homophone cannot transform');
  assert(!common.heardTransformation('乗着しました',words,true),'correction requires the whole final text');
  assert(!common.heardTransformation('到着',words,true),'unrelated word is not corrected');
 }
 assert(!common.heardTransformation('乗着',['闇落ち','やみおち'],true),'custom correction stays scoped');
 assert(!common.heardTransformation('乗着',['変身'],true),'custom correction does not affect default trigger');
 assert(!common.heardForbiddenWord('乗着',['蒸着','じょうちゃく'],true),'custom correction never causes NG death');
 assert(!common.heardTransformation('変身',['蒸着','じょうちゃく'],true),'custom word disables default keyword');
 assert(!common.heardTransformation('返信',['蒸着'],true),'default homophone correction does not leak into custom words');
 assert(common.heardTransformation('へんしん',['変身'],false),'default kana remains compatible');
 assert(common.heardTransformation('返信',['変身'],true));
 assert(!common.heardTransformation('返信',['変身'],false));
 assert(common.heardTransformation('変身',[],true),'old addon jobs remain supported');
 assert(common.heardTransformation('林檎',['リンゴ','りんご','林檎'],true),'voice-task accepted spelling');
 assert(common.heardTransformation('ロケット',['ロケット','ろけっと'],true),'voice-task keyword');
 assert(!common.heardTransformation('トマト',['ロケット','ろけっと'],true),'a different task word cannot advance the current step');
 const {validHeroSpeechDescriptor}=await load('src/main/heroSpeechBridge.ts','bridge');
 const job=(playerId,kind='hero',request=1)=>({playerId,kind,request,expires:11000,words:kind==='ng'?['タスク','たすく']:[]});
 const envelope={protocol:2,pid:99,port:12345,token:'a'.repeat(32),updated:10000,players:[job(1),job(1,'ng')]};
 assert(validHeroSpeechDescriptor(envelope,99,10000),'hero and NG may coexist on one player');
 assert(!validHeroSpeechDescriptor({...envelope,protocol:1},99,10000),'old protocol rejected');
 assert(!validHeroSpeechDescriptor({...envelope,players:[job(1),job(1)]},99,10000),'duplicate jobs rejected');
 assert(!validHeroSpeechDescriptor(envelope,98,10000),'other game PID rejected');
 assert(!validHeroSpeechDescriptor(envelope,99,12000),'stale descriptor rejected');
 const stoneJob={...job(1,'stone',20),maxCharacters:8};
 assert(validHeroSpeechDescriptor({...envelope,players:[job(1),job(1,'ng'),stoneJob]},99,10000),'three jobs can coexist');
 assert(!validHeroSpeechDescriptor({...envelope,players:[{...stoneJob,maxCharacters:13}]},99,10000));
 const sent=[], recognizers=[];
 let snapshot, available = false;
 const ngSent=new Set();
 globalThis.speechTestIpc={invoke:async(channel,session,player,request,text)=>{
  if(channel==='VOICE_STONE_LOCAL_STATUS') return {available, enabled:false};
  if(channel!=='NOS_NG_SPEECH_WORD') return snapshot;
  const job=snapshot?.players.find(p=>p.kind==='ng'&&p.playerId===player&&p.request===request);
  const key=JSON.stringify([session,player,request]);
  if(!job||ngSent.has(key)||!common.heardForbiddenWord(text,job.words,true)) return false;
  ngSent.add(key); sent.push(['NOS_HERO_SPEECH_WORD',session,player,request,'ng']); return true;
 }, send:(...args)=>sent.push(args)};
 globalThis.setInterval=()=>0; globalThis.clearInterval=()=>{};
 let now=10000; Date.now=()=>now;
 const fakeModel={terminate(){},KaldiRecognizer:class {
  events={}; removed=false;
  constructor(){recognizers.push(this)} on(name,handler){this.events[name]=handler} remove(){this.removed=true} acceptWaveform(){}
  setWords(value){this.wordTiming=value}
 }};
 globalThis.window={Vosk:{createModel:async()=>fakeModel}};
 globalThis.document={createElement:()=>({}),head:{appendChild:element=>element.onload()}};
 const {HeroSpeech}=await load('src/renderer/voice/heroSpeech.ts','renderer',true);
 const {GameState}=await load('src/common/AmongUsState.ts','states');
 const audio=()=>({connect(){},disconnect(){}});
 const context={sampleRate:48000,createScriptProcessor:()=>audio(),createGain:()=>({...audio(),gain:{value:1}}),destination:audio()};
 const speech=new HeroSpeech(context);
 const state={mod:'NoS',nosAddonIds:['tanuki.bcl.roles'],isHost:true,lobbyCode:'ROOM01',gameState:GameState.TASKS,players:[{id:1,isLocal:true}]};
 speech.setContext(state);
 let localAllowed=true;
 for(const [key,id] of [['local',1],['pc',2],['web',3],['mobile',4],['unknown',5]]) speech.setInput(key,audio(),id,()=>key!=='local'||localAllowed);
 speech.setPeerPlatform('pc','desktop'); speech.setPeerPlatform('web','web'); speech.setPeerPlatform('mobile','mobile');
 snapshot={pid:99,session:'a'.repeat(32),players:[job(1),job(1,'ng'),job(2),job(3),job(4),job(5)]};
 await speech.poll(); await speech.poll();
 assert.deepEqual([...speech.captures.keys()].sort(),[1,3,4],'host excludes PC/unknown audio');
 assert.equal(recognizers.length,3,'hero and NG share one recognizer per speaker');
 const local=speech.captures.get(1).recognizer;
 local.events.result({result:{text:'タスク'}}); local.events.result({result:{text:'タスク'}});
 assert.equal(sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='ng').length,1,'death report deduplicated');
 local.events.partialresult({result:{partial:'いま返信します'}});
 local.events.partialresult({result:{partial:'いま変'}});
 assert(!sent.some(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='hero'),'homophones and unfinished words cannot transform');
 local.events.partialresult({result:{partial:'いま変身して助けに'}});
 assert.equal(sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='hero').length,1,'first matching partial triggers immediately');
 local.events.partialresult({result:{partial:'いま変身して助けに行く'}});
 local.events.result({result:{text:'変身'}});
 assert.equal(sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='hero').length,1,'hero still works alongside NG');
 snapshot={...snapshot,players:[{...job(1,'hero',9),words:['蒸着','じょうちゃく']},job(1,'ng'),{...job(3,'hero',9),words:['闇落ち','やみおち']}]};
 await speech.poll();
 const customLocal=speech.captures.get(1).recognizer, customWeb=speech.captures.get(3).recognizer;
 const heroReports=()=>sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='hero').length;
 const beforeCustom=heroReports();
 customLocal.events.result({result:{text:'変身'}}); customWeb.events.result({result:{text:'蒸着'}});
 assert.equal(heroReports(),beforeCustom,'old keyword and another hero keyword cannot activate custom jobs');
 customLocal.events.partialresult({result:{partial:'ジョウ チャクしてから'}});
 customWeb.events.partialresult({result:{partial:'これで闇落ち'}});
 assert.equal(heroReports(),beforeCustom+2,'first partial accepts custom readings and host-recognised words');
 customLocal.events.result({result:{text:'じょうちゃく'}}); customWeb.events.result({result:{text:'闇落ち'}});
 assert.equal(heroReports(),beforeCustom+2,'local PC and host-recognised Web jobs use their own configured word');
 for (const request of [1000000001,1500000001]) {
  snapshot={...snapshot,players:[{...job(1,'hero',request),words:['承認']}]};
  await speech.poll();
  const task=speech.captures.get(1).recognizer;
  const before=heroReports();
  task.events.partialresult({result:{partial:'承認'}});
  assert.equal(heroReports(),before,'voice authentication and radio still wait for a stable result');
  task.events.result({result:{text:'承認'}});
  assert.equal(heroReports(),before+1);
 }
 for (const [i, sentence] of ['タスクを終わらせます','今からタスクを終わらせます','最後に残ったのはタスク','今から、タ ス クを終わらせます！','いまからたすくをおわらせます'].entries()) {
  const request=100+i;
  snapshot={...snapshot,players:[{...job(1,'ng',request),words:['タスク','たすく']}]};
  await speech.poll();
  const recognizer=speech.captures.get(1).recognizer;
  const reports=()=>sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[3]===request && a[4]==='ng');
  recognizer.events.partialresult({result:{partial:sentence}});
  assert.equal(reports().length,0,'an unfinished sentence cannot cause an NG death');
  recognizer.events.result({result:{text:'今から投票します'}});
  assert.equal(reports().length,0,'a sentence without the assigned word cannot cause an NG death');
  recognizer.events.result({result:{text:sentence}});
  recognizer.events.result({result:{text:sentence}});
  assert.equal(reports().length,1,'NG anywhere in a complete sentence sends exactly one death report');
 }
 snapshot={...snapshot,players:[stoneJob,{...stoneJob,playerId:3},{...stoneJob,playerId:2}]};
 await speech.poll();
 assert.deepEqual([...speech.captures.keys()].sort(),[1,3],'stone recognition keeps distributed routing');
 const stoneLocal=speech.captures.get(1).recognizer;
 assert.equal(stoneLocal.wordTiming,true,'word timing enabled');
 const stoneReports=()=>sent.filter(a=>a[0]==='NOS_HERO_SPEECH_WORD' && a[4]==='stone');
 stoneLocal.events.partialresult({result:{partial:'猫'}});
 stoneLocal.events.result({result:{text:'猫です'}});
 assert.equal(stoneReports().length,0,'partial and full-transcript-only results ignored');
 stoneLocal.events.result({result:{text:'えっと 猫 です',result:stoneTokens}});
 stoneLocal.events.result({result:{text:'犬',result:[{word:'犬',conf:1}]}});
 assert.equal(stoneReports().length,1,'one stone per request'); assert.equal(stoneReports()[0][5],'えっと猫です');
 snapshot={...snapshot,players:[{...job(3,'hero',9),words:['闇落ち','やみおち']}]};
 speech.setContext({...state,isHost:false}); await speech.poll();
 assert.equal(speech.captures.size,0,'nonhost cannot keep remote captures');
 snapshot={...snapshot,players:[job(1,'hero',2),job(3)]}; await speech.poll(); await speech.poll();
 assert.deepEqual([...speech.captures.keys()],[1],'nonhost recognises own microphone');
 const beforeMute=speech.captures.get(1); localAllowed=false;
 beforeMute.processor.onaudioprocess({}); assert(!speech.captures.has(1),'mute discards buffered recognition');
 await speech.poll(); assert(!speech.captures.has(1),'muted local input does not create recognizers');
 localAllowed=true; await speech.poll(); assert.notEqual(speech.captures.get(1),beforeMute,'unmute starts a fresh recognizer');
 speech.setContext({...state,isHost:true}); await speech.poll();
 assert(speech.captures.has(3)); now+=7000; snapshot.players.forEach(p=>p.expires=now+1000); await speech.poll();
 assert(!speech.captures.has(3),'expired platform declaration removes remote recognition');
 // Exchange the actual version payload fields between two renderer instances.
 const guest=new HeroSpeech(context);
 const hostState={...state,clientId:11,hostId:11,players:[{id:1,clientId:11,isLocal:true},{id:2,clientId:22}]};
 const guestState={...state,isHost:false,clientId:22,hostId:11,players:[{id:2,clientId:22,isLocal:true},{id:1,clientId:11}]};
 speech.setContext(hostState);
 guest.setContext(guestState);
 guest.setInput('local',audio(),2,()=>true);
 snapshot={...snapshot,players:[job(2,'ng'),job(2,'hero'),{...stoneJob,playerId:2,request:0}]};
 snapshot.players.forEach(p=>p.expires=now+30000);
 await guest.poll(); await guest.poll();
 assert.deepEqual(guest.announcement(),{speechHostId:11});
 guest.setPeerPlatform('other','desktop',33,{speechAccepted:[22]});
 guest.setPeerPlatform('host','desktop',11,{});
 await guest.poll();
 assert(guest.captures.has(2),'legacy host or another PC cannot silence local Vosk');
 speech.setPeerPlatform('pc','desktop',22,{speechHostId:33});
 assert.deepEqual(speech.announcement(),{speechAccepted:[]});
 speech.setPeerPlatform('pc','desktop',22,guest.announcement());
 assert.deepEqual(speech.announcement(),{speechAccepted:[22]});
 guest.setPeerPlatform('host','desktop',11,speech.announcement());
 await guest.poll();
 assert.equal(guest.captures.size,0,'acknowledged PC releases its local lightweight recognizer');
 await speech.poll(); await speech.poll();
 assert(speech.captures.has(2),'host without a shared model can still recognize the guest');
 snapshot.localNeuralConfigured=true;
 await speech.poll();
 assert(speech.live.has(2) && speech.recordings.has('2|stone'),'host uses shared recognition for all guest jobs');
 snapshot.localNeuralConfigured=false;
 guest.setContext({...guestState,hostId:33});
 await guest.poll(); await guest.poll();
 assert(guest.captures.has(2),'host migration invalidates the previous acknowledgement');
 guest.setContext(guestState);
 guest.setPeerPlatform('host','desktop',11,{speechAccepted:[22]});
 await guest.poll();
 guest.setContext({...guestState,players:[guestState.players[0],{...guestState.players[1],disconnected:true}]});
 await guest.poll(); await guest.poll();
 assert(guest.captures.has(2),'disconnected host cannot keep the local microphone delegated');
 guest.setContext(guestState);
 guest.setPeerPlatform('host','desktop',11,{speechAccepted:[22]});
 await guest.poll();
 now+=6600;
 await guest.poll(); await guest.poll(); await speech.poll();
 assert(guest.captures.has(2) && !speech.captures.has(2),'expired declarations return recognition to the guest');
 available=true;
 guest.setContext(guestState);
 await guest.poll();
 assert.deepEqual(guest.announcement(),{},'installed but explicitly disabled stays local');
 guest.setPeerPlatform('host','desktop',11,{speechAccepted:[22]});
 snapshot.localNeuralConfigured=true;
 await guest.poll();
 assert(guest.live.has(2),'installed shared model takes priority over stale acknowledgements');
 speech.setPeerPlatform('pc','desktop',22,guest.announcement());
 await speech.poll();
 assert(!speech.live.has(2),'host drops PC after delegation is withdrawn');
 guest.dispose();
 const many=[6,7,8,9,10,11];
 for(const id of many) {
  speech.setInput('pc'+id,audio(),id,()=>true);
  speech.setPeerPlatform('pc'+id,'desktop',id+100,{speechHostId:11});
 }
 snapshot.players=many.map(id=>({...job(id,'ng'),expires:now+5000}));
 await speech.poll();
 const taken=[], pending=[];
 const invoke=globalThis.speechTestIpc.invoke;
 globalThis.speechTestIpc.invoke=(channel,...args)=>channel==='HERO_SPEECH_LOCAL_TRANSCRIBE'
  ? new Promise(resolve=>pending.push(resolve)) : invoke(channel,...args);
 for(const [id,c] of speech.live) c.audio.takeLive=(_now,transform)=>{
  assert.equal(transform,false,'an NG-only request never asks for hero previews');
  if(!taken.includes(id)){taken.push(id);return {wav:new Uint8Array(100),heroOnly:false,final:true};}
 };
 await speech.poll();
 assert.deepEqual(taken,[6,7,8,9],'keep extra speakers buffered while all four worker slots are busy');
 pending.splice(0).forEach(resolve=>resolve(false));
 await new Promise(resolve=>setImmediate(resolve));
 await speech.poll();
 assert.deepEqual(taken,many,'all six delegated speakers are processed across two polls');
 pending.forEach(resolve=>resolve(false));
 globalThis.speechTestIpc.invoke=invoke;
 speech.setContext({...state,gameState:GameState.MENU});
 assert.equal(speech.captures.size,0,'leaving game clears recognition');
 speech.dispose();
 let createdAfterDispose=0;
 window.Vosk.createModel=async()=>{createdAfterDispose++;return fakeModel;};
 const lateSpeech=new HeroSpeech(context); lateSpeech.setContext(state);
 const pendingLibrary=lateSpeech.ensureModel(); lateSpeech.dispose(); await pendingLibrary;
 assert.equal(createdAfterDispose,0,'removed addon cannot start model loading after its library resolves');
 let finishModel, terminated=false;
 window.Vosk.createModel=()=>new Promise(resolve=>{finishModel=resolve;});
 const loadingSpeech=new HeroSpeech(context); loadingSpeech.setContext(state);
 const pendingModel=loadingSpeech.ensureModel(); await Promise.resolve();
 loadingSpeech.dispose(); finishModel({...fakeModel,terminate(){terminated=true;}}); await pendingModel;
 assert(terminated,'a model already loading when addon is removed is terminated on completion');
 console.log('PASS distributed speech: routing, shared recognizers, replay suppression, protocol and lifecycle');
} finally {
 globalThis.setInterval=originalInterval; globalThis.clearInterval=originalClear; Date.now=originalNow;
 await rm(directory,{recursive:true,force:true});
}
