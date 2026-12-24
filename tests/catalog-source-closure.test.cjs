'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../catalog-backend'),sha=v=>crypto.createHash('sha256').update(v).digest('hex');
test('the independent catalog preserves its deployed closure, family evidence and source policy binding',()=>{
  const baseline=JSON.parse(fs.readFileSync(path.join(root,'baseline-provenance.json'),'utf8'));
  assert.equal(baseline.base_image,'us-west1-docker.pkg.dev/pivota-prod/cloud-run-source-deploy/pokemon-commerce-index-beta@sha256:414ed819e56fcb21224609dfc1a793e9be3acf266c42cd8a60314f35abbdd519');
  const ordered=Object.fromEntries(Object.keys(baseline.source_files).sort().map(k=>[k,baseline.source_files[k]]));
  assert.equal(sha(JSON.stringify(ordered)),'1de57ee4f36372861ffd0c39662cd3b2c49bfa0f83457c6e849cc096883c6e0b');
  const current=Object.fromEntries(Object.keys(ordered).map(name=>[name,sha(fs.readFileSync(path.join(root,name)))]));
  assert.equal(Object.keys(current).length,69);
  const changed=Object.keys(current).filter(name=>current[name]!==ordered[name]).sort();
  assert.deepEqual(changed,['pokemon_index/collector_discovery.py','pokemon_index/collector_journey.py','pokemon_index/core.py','pokemon_index/source-family-admission-v1.json']);
  const script="import ast,json,sys; m=ast.parse(open(sys.argv[1]).read()); values=[ast.literal_eval(n.value) for n in m.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='RUNTIME_SOURCES' for t in n.targets)]; assert len(values)==1; print(json.dumps(values[0]))";
  const result=spawnSync('python3',['-B','-c',script,path.join(root,'pokemon_index/collector_journey.py')],{encoding:'utf8',timeout:5000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stderr);const names=JSON.parse(result.stdout);
  assert.deepEqual(names.map(n=>'pokemon_index/'+n).sort(),Object.keys(current).sort());
  const capsule=JSON.parse(fs.readFileSync(path.join(root,'pokemon_index/source-family-admission-v1.json'),'utf8')),{source_policy_sha256,...scope}=capsule;
  assert.deepEqual(scope,baseline.capsule_scope);
  assert.equal(source_policy_sha256,sha(JSON.stringify(names.filter(n=>n!=='source-family-admission-v1.json').map(n=>[n,current['pokemon_index/'+n]]))));
  assert.equal(capsule.active_count,811);assert.equal(capsule.capture_count,811);
});

test('exact shopper printing requests and replies use the independent catalog', () => {
  const script = path.resolve(root, '../cloud/pokemon/catalog/test_exact_printing_phrases.py');
  const result = spawnSync('python3', ['-B', script], { encoding: 'utf8', timeout: 30000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('search facts kept for one served catalog snapshot never change a result or reach another snapshot', () => {
  const script = path.resolve(root, '../cloud/pokemon/catalog/test_search_snapshot_facts.py');
  const result = spawnSync('python3', ['-B', script], { encoding: 'utf8', timeout: 60000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
