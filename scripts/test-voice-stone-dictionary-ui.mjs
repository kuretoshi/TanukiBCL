import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,readdir,unlink,rmdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import electron from 'electron';
const directory=await mkdtemp(join(tmpdir(),'tanuki-dictionary-ui-'));
const mock=`export const ipcRenderer={invoke:async(channel,value)=>{
 if(channel==='VOICE_STONE_DICTIONARY_GET')return structuredClone(globalThis.__doc);
 if(channel==='VOICE_STONE_DICTIONARY_SET'){globalThis.__saves++;if(globalThis.__doc.editable!==true)throw Error('Host only');globalThis.__doc={...value,editable:true,shared:true};return structuredClone(globalThis.__doc);}
 throw Error(channel);
}};export const shell={};`;
const source=`import React from 'react';import{createRoot}from'react-dom/client';import{ThemeProvider,createTheme,CssBaseline}from'@mui/material';
import Dictionary from './src/renderer/settings/sections/VoiceStoneDictionarySettings';
globalThis.__saves=0;globalThis.__doc={schema:1,entries:[{word:'もちの神',readings:['もちのかみ']}],editable:globalThis.__host,shared:true,ready:true};
createRoot(document.getElementById('root')).render(<ThemeProvider theme={createTheme({palette:{mode:'dark'}})}><CssBaseline/><Dictionary/></ThemeProvider>);
const pause=()=>new Promise(r=>setTimeout(r,40));const check=(v,m)=>{if(!v)throw Error(m)};
const wait=async(fn)=>{for(let i=0;i<100;i++){if(fn())return;await pause();}throw Error('UI timeout')};
const button=(label)=>[...document.querySelectorAll('button')].find(e=>e.textContent===label);
const input=async(label,text)=>{const l=[...document.querySelectorAll('label')].find(e=>e.textContent===label);const el=document.getElementById(l.htmlFor);const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));await pause();};
globalThis.__done=(async()=>{
 await wait(()=>document.body.textContent.includes('1 / 100語'));
 if(globalThis.__host){
  check(!document.querySelector('input').disabled,'Host can edit');await input('石にする単語','しょうゆ');await input('別の表記・読み方（任意）','しょーゆ');button('登録').click();
  await wait(()=>document.body.textContent.includes('2 / 100語'));check(globalThis.__saves===1,'One registration saved');
  button('編集').click();await input('石にする単語','餅の神');button('変更を保存').click();await wait(()=>document.body.textContent.includes('餅の神'));
  button('削除').click();await wait(()=>document.body.textContent.includes('1 / 100語'));
  await input('石にする単語','しょうゆ');button('登録').click();await wait(()=>document.body.textContent.includes('すでに登録'));check(globalThis.__saves===3,'Invalid duplicate does not save');
 }else{
  check(button('登録').disabled&&button('編集').disabled&&button('削除').disabled,'Participant readonly controls');
  check([...document.querySelectorAll('input,textarea')].filter(e=>e.getAttribute('aria-hidden')!=='true').every(e=>e.disabled),'Participant fields disabled');
  button('登録').click();check(globalThis.__saves===0,'No participant writes');
  globalThis.__doc.entries.push({word:'醤油',readings:['しょうゆ']});button('再読み込み').click();await wait(()=>document.body.textContent.includes('2 / 100語'));
 }
 check(document.documentElement.scrollWidth<=innerWidth,'No horizontal overflow');return {host:globalThis.__host,saves:globalThis.__saves};
})().catch(e=>({error:e.message}));`;
try{
 const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,platform:'browser',format:'iife',write:false,define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'mock',setup(b){b.onResolve({filter:/electron-bridge$/},()=>({path:'mock',namespace:'dictionary'}));b.onLoad({filter:/.*/,namespace:'dictionary'},()=>({contents:mock}));}}]});
 await writeFile(join(directory,'ui.js'),bundle.outputFiles[0].contents);
 await writeFile(join(directory,'index.html'),'<!doctype html><meta charset=utf-8><body style="padding:16px"><div id=root></div>');
 const runner=`const{app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(directory,'profile'))});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{try{const results=[];for(const host of [true,false]){const win=new BrowserWindow({show:false,width:640,height:860,webPreferences:{backgroundThrottling:false}});await win.loadFile(${JSON.stringify(join(directory,'index.html'))});await win.webContents.executeJavaScript('globalThis.__host='+host);await win.webContents.executeJavaScript(require('fs').readFileSync(${JSON.stringify(join(directory,'ui.js'))},'utf8'));const result=await win.webContents.executeJavaScript('globalThis.__done');if(result.error)throw Error(JSON.stringify(result));results.push(result);win.destroy();}console.log('RESULT:'+JSON.stringify(results));app.exit(0);}catch(e){console.error(e);app.exit(1);}});`;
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
