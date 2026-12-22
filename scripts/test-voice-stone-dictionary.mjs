import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,readFile,writeFile,readdir,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
async function load(path){
 const bundle=await build({entryPoints:[path],bundle:true,write:false,format:'esm',platform:'node'});
 return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
}
const {parseVoiceStoneDictionary:parse,registeredStoneWord:select,registeredStoneTokens:tokens}=await load('src/common/VoiceStoneDictionary.ts');
const {validRoomStoneDictionary:validRoom,roomStoneDictionary:room}=await load('src/common/VoiceStoneDictionary.ts');
const {dictionaryAccess,dictionaryView}=await load('src/main/voiceStoneDictionaryAccess.ts');
const {GameState}=await load('src/common/AmongUsState.ts');
const {VoiceStoneDictionaryStore}=await load('src/main/voiceStoneDictionary.ts');
const d=parse({schema:1,entries:[{word:'もち'},{word:'もちの神',readings:['もちのかみ']},{word:'ＮＧ',readings:['えぬじー']}]});
for(const text of ['もちの神','えっと、もちの神です','もちの 神','もちのかみ'])
 assert.deepEqual(select(text,4,d),{matched:true,word:'もちの神'});
assert.deepEqual(select('もちの神',3,d),{matched:true,word:undefined},'Never fall back to もちの when registered compound is too long');
assert.deepEqual(select('別の言葉',12,d),{matched:false});
assert.deepEqual(select('NGよりもちの神',12,d),{matched:true,word:'NG'});
const good=[{word:'もちの',conf:.9},{word:'神',conf:.95}];
assert.deepEqual(tokens(good,true,4,d),{matched:true,word:'もちの神'});
assert.deepEqual(tokens(good,false,4,d),{matched:false});
assert.deepEqual(tokens([{word:'もちの',conf:.9},{word:'神',conf:.2}],true,4,d),{matched:true,word:undefined});
for(const bad of [null,{schema:2,entries:[]},{schema:1,entries:[{word:'猫 犬'}]},
 {schema:1,entries:[{word:'NG'},{word:'ｎｇ'}]}, {schema:1,entries:[{word:'猫',readings:null}]},
 {schema:1,entries:[{word:'猫',readings:['a','b','c','d']}]}, {schema:1,entries:Array(101).fill({word:'猫'})}]) assert.throws(()=>parse(bad));
const shared={...d,ready:true,revision:1};
assert.equal(validRoom(shared),true);assert.deepEqual(room(shared),d);
for(const v of [undefined,{...shared,ready:false},{...shared,revision:-1},{...shared,error:'x'.repeat(257)}])assert.deepEqual(room(v),{schema:1,entries:[]});
const participant={gameState:GameState.LOBBY,isHost:false};
assert.deepEqual(dictionaryAccess(participant),{shared:true,editable:false});
assert.deepEqual(dictionaryAccess({...participant,isHost:true}),{shared:true,editable:true});
assert.equal(dictionaryAccess({gameState:GameState.MENU,isHost:false}).editable,true);
let reads=0;
const forbiddenLocalStore={load(){reads++;throw Error('Private participant file must not be read');}};
const hostView=await dictionaryView(forbiddenLocalStore,participant,shared);
assert.deepEqual(hostView.entries,d.entries);assert.equal(hostView.editable,false);
const waiting=await dictionaryView(forbiddenLocalStore,participant,undefined);
assert.deepEqual(waiting.entries,[]);assert.equal(waiting.ready,false);assert.equal(reads,0);
const transfer=await dictionaryView(forbiddenLocalStore,{...participant,isHost:true},shared);
assert.deepEqual(transfer.entries,d.entries);assert.equal(transfer.editable,true);assert.equal(reads,0);
const dir=await mkdtemp(join(tmpdir(),'tanuki-stone-dictionary-'));
try {
 const store=new VoiceStoneDictionaryStore(dir);
 assert.deepEqual(await store.load(),{schema:1,entries:[]});
 await store.save(d);assert.deepEqual(await store.load(),d);
 const file=join(dir,'VoiceStoneDictionary.json'),before=await readFile(file);
 await assert.rejects(store.save({schema:1,entries:[{word:'<猫>'}]}));assert.deepEqual(await readFile(file),before);
 await writeFile(file,Buffer.alloc(8193));await assert.rejects(store.load());
 await store.save(d);assert.deepEqual(await store.load(),d);
 assert.deepEqual(await readdir(dir),['VoiceStoneDictionary.json'],'No temporary save files remain');
 console.log('PASS: compound boundaries, aliases, limits, Vosk confidence, validation and isolated shared-file round trips.');
} finally {
 for(const name of await readdir(dir))await unlink(join(dir,name));
 await rmdir(dir);
}
