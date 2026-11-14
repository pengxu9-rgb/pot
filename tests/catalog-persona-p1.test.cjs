'use strict';
// 2026-11-13 persona P1 catalog fixes (rarity words, "from 151", clarification
// replies, alt art). Runs the ACTIVE catalog-backend modules on a synthetic,
// network-free catalog. Not live catalog evidence: the real-DB 4102-case
// qualifier remains the release gate.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
function python(value,seed){
  const env=seed===undefined?process.env:{...process.env,PYTHONHASHSEED:String(seed)};
  const r=spawnSync('python3',['-B','-m','tests.catalog_persona_rehearsal'],{cwd:path.join(root,'commerce-backend'),input:JSON.stringify(value),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024,env});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
}
test('persona P1 catalog checks pass on the active catalog modules with no live, display or copy claims',()=>{
  const result=python({operation:'selftest'});
  assert.equal(result.selftest,'PASS');assert.ok(result.checks>=98);
  assert.equal(result.live_catalog_evidence,false);assert.equal(result.public_display_rights,false);assert.equal(result.physical_copy_verified,false);
  for(const [name,hash] of Object.entries(result.active_modules)){
    assert.ok(name.startsWith('catalog-backend/pokemon_index/'));
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex'),hash);
  }
});
test('a release clarification answered in prose re-runs the exact path on identity words',()=>{
  const r=python({operation:'replay',request:{turns:[{type:'ask',question:'how much is charizard ex 199/165'},{type:'reply',text:'english, set code SV03.5'}],limit:5}});
  assert.deepEqual(r.candidate_cards.map(c=>c.card_id),['en:SV03.5:199/165:holo']);
  assert.notEqual(r.status,'followup_clarification_needed');assert.equal(r.purchase_ready,false);
  const refused=python({operation:'replay',request:{turns:[{type:'ask',question:'how much is charizard ex 199/165'},{type:'reply',text:'scarlet & violet 151, set code MEW'}],limit:5}});
  assert.equal(refused.status,'followup_clarification_needed');assert.deepEqual(refused.scope_filters,{});
});
test('order-sensitive replies give the same answer under every hash seed (an ambiguous release is refused, never picked)',()=>{
  const digests=new Set();
  for(const seed of [0,1,2,3,4,5]){
    const r=python({operation:'determinism'},seed);digests.add(r.determinism);
    assert.equal(r.cases[0][0],'followup_clarification_needed');assert.deepEqual(r.cases[0][1],{});
    assert.equal(python({operation:'selftest'},seed).selftest,'PASS');
  }
  assert.equal(digests.size,1,'results depend on PYTHONHASHSEED');
});
