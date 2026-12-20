'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {zipFixture}=require('./zip-fixture.cjs');
const {ModOverrides,readModIds,parseModsToml}=require('../src/mod-overrides.cjs');
const toml=id=>`modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="${id}"\nversion="1"\n[[dependencies.${id}]]\nmodId="minecraft"\nmandatory=true\n`;
async function setup(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'astral-modids-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const i={instance:dir,gameDirectory:path.join(dir,'minecraft')};await fs.mkdir(path.join(i.gameDirectory,'mods'),{recursive:true});const jar=(name,id)=>fs.writeFile(path.join(i.gameDirectory,'mods',name),zipFixture([['META-INF/mods.toml',toml(id)]]));return {i,jar,mods:path.join(i.gameDirectory,'mods')};}

test('mods.toml modIds come only from [[mods]] tables, never dependencies',async t=>{
 assert.deepEqual(parseModsToml(toml('JEI')),['jei']);
 const {i,jar}=await setup(t);await jar('jei.jar','jei');
 assert.deepEqual(await readModIds(path.join(i.gameDirectory,'mods','jei.jar')),['jei']);
 await fs.writeFile(path.join(i.gameDirectory,'mods','broken.jar'),'not a zip');
 assert.deepEqual(await readModIds(path.join(i.gameDirectory,'mods','broken.jar')),[]);
});
test("player's newer version replaces the official jar, which is not restored and comes back when the player's jar is removed",async t=>{
 const {i,jar,mods}=await setup(t);await jar('jei-1.0.jar','jei');await jar('other.jar','other');await jar('jei-2.0.jar','jei');
 const official=new Set(['mods/jei-1.0.jar','mods/other.jar']),o=new ModOverrides(i);
 const notes=await o.resolve(official);
 assert.equal(notes.length,1);assert.match(notes[0],/jei-2\.0\.jar/);
 assert.deepEqual((await fs.readdir(mods)).sort(),['jei-2.0.jar','other.jar']);
 let prep=await o.prepare(official);assert.ok(prep.exclude.has('mods/jei-1.0.jar'));assert.equal(prep.exclude.has('mods/other.jar'),false);
 await fs.rm(path.join(mods,'jei-2.0.jar'));
 prep=await o.prepare(official);assert.equal(prep.exclude.size,0);
 assert.deepEqual((await fs.readdir(mods)).sort(),['jei-1.0.jar','other.jar']);
});
test('a deleted official mod already known by modId is not re-downloaded when the player supplies the same mod',async t=>{
 const {i,jar,mods}=await setup(t);await jar('jei-1.0.jar','jei');const official=new Set(['mods/jei-1.0.jar']),o=new ModOverrides(i);
 assert.deepEqual(await o.resolve(official),[]);
 await fs.rm(path.join(mods,'jei-1.0.jar'));await jar('jei-2.0.jar','jei');
 const prep=await o.prepare(official);assert.ok(prep.exclude.has('mods/jei-1.0.jar'));
 assert.deepEqual(await o.resolve(official),[]);
});
test('disabled official mods stay disabled; ambiguous or protected duplicates only warn and keep every file',async t=>{
 const {i,jar,mods}=await setup(t);await jar('extra.jar','extra');await fs.rename(path.join(mods,'extra.jar'),path.join(mods,'extra.jar.disabled'));
 const o=new ModOverrides(i);const prep=await o.prepare(new Set(['mods/extra.jar']));assert.ok(prep.exclude.has('mods/extra.jar'));assert.match(prep.notes[0],/отключён/);
 await jar('a.jar','dup');await jar('b.jar','dup');
 const two=await o.resolve(new Set());assert.equal(two.length,1);assert.match(two[0],/«dup».*a\.jar.*b\.jar/);
 assert.ok(await fs.stat(path.join(mods,'b.jar')));
 await fs.rm(path.join(mods,'b.jar'));await jar('astral-atmosphere-0.1.0.jar','dup');
 const managed=await o.resolve(new Set(['mods/astral-atmosphere-0.1.0.jar']),new Set(['mods/astral-atmosphere-0.1.0.jar']));
 assert.match(managed[0],/несколько версий/);
 assert.ok(await fs.stat(path.join(mods,'astral-atmosphere-0.1.0.jar')));assert.ok(await fs.stat(path.join(mods,'a.jar')));
});
test('duplicates shipped by the pack itself (balm 7.3.38 + 7.3.43) never block or move files',async t=>{
 const {i,jar,mods}=await setup(t);await jar('balm-forge-1.20.1-7.3.38-all.jar','balm');await jar('balm-forge-1.20.1-7.3.43.jar','balm');
 const official=new Set(['mods/balm-forge-1.20.1-7.3.38-all.jar','mods/balm-forge-1.20.1-7.3.43.jar']);
 assert.deepEqual(await new ModOverrides(i).resolve(official),[]);
 assert.deepEqual((await fs.readdir(mods)).sort(),['balm-forge-1.20.1-7.3.38-all.jar','balm-forge-1.20.1-7.3.43.jar']);
});
