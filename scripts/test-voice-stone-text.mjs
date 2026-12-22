import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({ entryPoints: ['src/common/VoiceStoneDictionary.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { stoneDictionaryText: select, parseVoiceStoneDictionary: parse } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
const empty = parse({schema:1,entries:[]});
const dictionary = parse({schema:1,entries:[{word:'醤油',readings:['ショーユ']},{word:'もちの神',readings:['もちのかみ']}]});
for (const [text,limit,expected] of [
  ['もちの神',4,'もちの神'],['もちの神です',3,'もちの'],['えっと、猫です。',8,'えっと猫です'],
  ['インポスターが来た',8,'インポスターが来'],['ＴＡＳＫです',4,'TASK'],['𠮷野家です',1,'𠮷'],
  ['',8,undefined],['<b>猫',8,undefined],['猫\n犬',8,undefined],['猫🐈',8,undefined],['あ'.repeat(4097),8,undefined],
]) assert.equal(select(text,limit,empty),expected,`${text.slice(0,20)} / ${limit}`);
assert.equal(select('ぼくはしょーゆが好き',6,dictionary),'ぼくは醤油が');
assert.equal(select('いまからもちのかみ',4,dictionary),'いまから','A later registered word cannot replace the start of the sentence');
assert.equal(select('もちのかみです',3,dictionary),'もちの','Registered display text is also truncated to the room limit');
assert.equal(select('ABC',0,empty),undefined);
assert.equal(select('ABC',13,empty),undefined);
console.log('PASS Voice Stone text prefixes: sentence boundaries, configurable truncation, Unicode, dictionary-in-place and malformed input.');
