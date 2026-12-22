import assert from 'node:assert/strict';
import {readFile,readdir,stat,writeFile,mkdir,rm} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {rustResourcePaths} from './tauri-rust-resources.mjs';
import {writeUpdateZip} from './tauri-update-zip.mjs';
const root=resolve(import.meta.dirname,'..');
const target=process.env.CARGO_TARGET_DIR?resolve(process.env.CARGO_TARGET_DIR):join(root,'src-tauri/target');
const {version}=JSON.parse(await readFile(join(root,'src-tauri/tauri.conf.json'),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const hashFile=async file=>{const sha=createHash('sha256');for await(const bytes of createReadStream(file))sha.update(bytes);return sha.digest('hex');};
async function files(path){const meta=await stat(path);if(meta.isFile())return[path];const list=[];for(const name of await readdir(path))list.push(...await files(join(path,name)));return list;}
const exe=await readFile(join(target,'release/tanuki-bcl-tauri.exe'));
const marker=Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK');const at=exe.indexOf(marker);assert(at>=0&&exe.lastIndexOf(marker)===at);exe.write('__TAURI_BUNDLE_TYPE_VAR_NSS',at,'ascii');
const payload=[{name:'tanuki-bcl-tauri.exe',bytes:exe}];const prepared=join(root,'out/tauri-backend');
for(const name of rustResourcePaths)for(const path of await files(join(prepared,name)))payload.push({name:`backend/${relative(prepared,path).replaceAll('\\','/')}`,path});
const manifest={schema:1,product:'work.kuretoshi.tanukibcl.tauri.beta',platform:'windows-x86_64',version,files:[]};
for(const entry of payload)manifest.files.push({path:entry.name,size:entry.bytes?.length??(await stat(entry.path)).size,sha256:entry.bytes?hash(entry.bytes):await hashFile(entry.path)});
const dist=join(root,'dist-tauri');await mkdir(dist,{recursive:true});
const name=`TanukiBCL-Tauri-Update-${version}.zip`;const destination=join(dist,name);const partial=destination+'.partial';
try{await writeUpdateZip(partial,[{name:'update-manifest.json',bytes:Buffer.from(JSON.stringify(manifest,null,2)+'\n')},...payload.map(v=>({...v,name:`payload/${v.name}`}))]);
    // Test compressed streams/CRC and compare every hash without extraction.
    const seven='C:/Program Files/7-Zip/7z.exe';execFileSync(seven,['t',partial],{windowsHide:true,stdio:'pipe'});
    for(const entry of manifest.files){const bytes=execFileSync(seven,['e','-so',partial,`payload/${entry.path}`],{windowsHide:true,maxBuffer:128*1024*1024});assert.equal(bytes.length,entry.size);assert.equal(hash(bytes),entry.sha256);}
    const {link,unlink}=await import('node:fs/promises');await link(partial,destination);await unlink(partial);
    const sha256=await hashFile(destination);await writeFile(destination+'.sha256',`${sha256}  ${name}\n`);
    const report={passed:true,version,filename:name,sha256,bytes:(await stat(destination)).size,files:manifest.files,resourceTreeCopied:false};
    await writeFile(join(root,`docs/validation-internal-update-package-${version.replace('-tauri-beta.','-beta')}.json`),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({...report,files:report.files.length}));
}finally{await rm(partial,{force:true});}
