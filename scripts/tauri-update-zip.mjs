// Small ZIP writer for the application update payload. Process one file at a
// time and reuse prepared resources; never make a second resource/model tree.
import {open,readFile} from 'node:fs/promises';
import {crc32,deflateRawSync} from 'node:zlib';
export async function writeUpdateZip(destination, entries) {
    const output=await open(destination,'wx');let offset=0;const directory=[];
    const write=async bytes=>{await output.writeFile(bytes);offset+=bytes.length;};
    try {
        for(const entry of entries){
            const name=Buffer.from(entry.name,'utf8');const bytes=entry.bytes??await readFile(entry.path);
            const compressed=deflateRawSync(bytes,{level:6});const crc=crc32(bytes);const start=offset;
            const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(0x800,6);local.writeUInt16LE(8,8);
            local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(bytes.length,22);local.writeUInt16LE(name.length,26);
            await write(local);await write(name);await write(compressed);
            const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0x800,8);central.writeUInt16LE(8,10);
            central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(bytes.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(start,42);
            directory.push(central,name);
        }
        const start=offset;for(const bytes of directory)await write(bytes);
        const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(offset-start,12);end.writeUInt32LE(start,16);await write(end);await output.sync();
    }finally{await output.close();}
}
