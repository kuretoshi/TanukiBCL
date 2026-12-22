import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,readdir,unlink,rmdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import electron from 'electron';
const directory=await mkdtemp(join(tmpdir(),'tanuki-dictionary-ui-'));
const mock=`export const ipcRenderer={invoke:async(channel,value)=>{
 if(channel==='VOICE_STONE_LOCAL_STATUS')return {available:true,enabled:true,runtimeInstalled:true,modelAvailable:true};
 if(channel==='OPEN_SPEECH_DICTIONARY'){globalThis.__opened=(globalThis.__opened??0)+1;return true;}
 if(channel==='VOICE_STONE_DICTIONARY_GET')return structuredClone(globalThis.__doc);
 if(channel==='VOICE_STONE_DICTIONARY_SET'){globalThis.__saves++;if(globalThis.__doc.editable!==true)throw Error('Host only');globalThis.__doc={...value,editable:true,shared:true};return structuredClone(globalThis.__doc);}
 throw Error(channel);
}};export const shell={};`;
const source=`import React from 'react';import{createRoot}from'react-dom/client';import{ThemeProvider,createTheme,CssBaseline}from'@mui/material';
import Dictionary from './src/renderer/settings/sections/VoiceStoneDictionarySettings';import SpeechSettings from './src/renderer/settings/sections/VoiceStoneSpeechSettings';
globalThis.__saves=0;globalThis.__doc={schema:1,entries:[{word:'もちの神',readings:['もちのかみ']}],editable:globalThis.__host,shared:true,ready:true};
const root=createRoot(document.getElementById('root'));const show=(content)=>root.render(<ThemeProvider theme={createTheme({palette:{mode:'dark'}})}><CssBaseline/>{content}</ThemeProvider>);show(<SpeechSettings/>);
const pause=()=>new Promise(r=>setTimeout(r,40));const check=(v,m)=>{if(!v)throw Error(m)};
const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await pause();}throw Error('UI timeout')};
const button=(label)=>[...document.querySelectorAll('button')].find(e=>e.textContent===label);
const input=async(label,text)=>{const l=[...document.querySelectorAll('label')].find(e=>e.textContent===label);const el=document.getElementById(l.htmlFor);const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));await pause();};
globalThis.__done=(async()=>{
 await wait(()=>button('辞書登録'));check(!document.querySelector('textarea'),'Inline editor must not appear on speech settings');button('辞書登録').click();await pause();check(globalThis.__opened===1,'Dictionary button opens dedicated window route');show(<Dictionary/>);
 await wait(()=>document.body.textContent.includes('1 / 100語'));
 if(globalThis.__host){
  check(!document.querySelector('input').disabled,'Host can edit');await input('単語名','しょうゆ');await input('読み方','しょーゆ');button('登録').click();
  await wait(()=>document.body.textContent.includes('2 / 100語'));check(globalThis.__saves===1,'One registration saved');
  button('編集').click();await input('単語名','餅の神');button('変更を保存').click();await wait(()=>document.body.textContent.includes('餅の神'));
  button('削除').click();await wait(()=>document.body.textContent.includes('1 / 100語'));
  await input('単語名','しょうゆ');button('登録').click();await wait(()=>document.body.textContent.includes('すでに登録'));check(globalThis.__saves===3,'Invalid duplicate does not save');
 }else{
  check(button('登録').disabled&&button('編集').disabled&&button('削除').disabled,'Participant readonly controls');
  check([...document.querySelectorAll('input,textarea')].filter(e=>e.getAttribute('aria-hidden')!=='true').every(e=>e.disabled),'Participant fields disabled');
  button('登録').click();check(globalThis.__saves===0,'No participant writes');
  globalThis.__doc.entries.push({word:'醤油',readings:['しょうゆ']});button('再読み込み').click();await wait(()=>document.body.textContent.includes('2 / 100語'));
 }
 check(document.documentElement.scrollWidth<=innerWidth,'No horizontal overflow');return {host:globalThis.__host,saves:globalThis.__saves};
})().catch(e=>({error:e.message}));`;
try{
 const factory=await build({entryPoints:['src/main/speechDictionaryWindow.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],write:false});
 await writeFile(join(directory,'factory.cjs'),factory.outputFiles[0].contents);await writeFile(join(directory,'preload.cjs'),'');
 const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,platform:'browser',format:'iife',write:false,define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'mock',setup(b){b.onResolve({filter:/electron-bridge$/},()=>({path:'mock',namespace:'dictionary'}));b.onLoad({filter:/.*/,namespace:'dictionary'},()=>({contents:mock}));}}]});
 await writeFile(join(directory,'ui.js'),bundle.outputFiles[0].contents);
 await writeFile(join(directory,'index.html'),'<!doctype html><meta charset=utf-8><body style="padding:16px"><div id=root></div>');
 const runner=`const{app,BrowserWindow}=require('electron');const{createSpeechDictionaryWindow}=require(${JSON.stringify(join(directory,'factory.cjs'))});app.setPath('userData',${JSON.stringify(join(directory,'profile'))});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{try{const results=[];for(const host of [true,false]){let loaded;let closed=false;const win=createSpeechDictionaryWindow(${JSON.stringify(join(directory,'preload.cjs'))},(window,view)=>{if(view!=='speech-dictionary')throw Error('Wrong dictionary view');loaded=window.loadFile(${JSON.stringify(join(directory,'index.html'))});},()=>{closed=true;});win.show=()=>{};await loaded;await win.webContents.executeJavaScript('globalThis.__host='+host);await win.webContents.executeJavaScript(require('fs').readFileSync(${JSON.stringify(join(directory,'ui.js'))},'utf8'));const result=await win.webContents.executeJavaScript('globalThis.__done');if(result.error)throw Error(JSON.stringify(result));results.push(result);win.destroy();if(!closed)throw Error('Missing window close callback');}console.log('RESULT:'+JSON.stringify(results));app.exit(0);}catch(e){console.error(e);app.exit(1);}});`;
 await writeFile(join(directory,'runner.cjs'),runner);
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const result=spawnSync(electron,[join(directory,'runner.cjs')],{env,windowsHide:true,encoding:'utf8',timeout:60000,maxBuffer:1024*1024});
 assert.equal(result.status,0,result.stdout+result.stderr+String(result.error||''));
 console.log('PASS: actual React/MUI dictionary register, edit, delete, validation, participant readonly and refresh; no horizontal overflow.');
}finally{
 const fs=await import('node:fs/promises');const root=resolve(directory);
 assert.ok(root.startsWith(resolve(tmpdir())+ '\\')||root.startsWith(resolve(tmpdir())+'/'));
 await fs.rm(root,{recursive:true,force:true});
}
