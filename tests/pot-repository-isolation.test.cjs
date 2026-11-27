'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
test('single-commit composer binds both runtimes and excludes credentials, workflows and backend fixtures',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pot-monorepo-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const source=path.join(temp,'source'),output=path.join(temp,'context');fs.mkdirSync(source);
 const write=(name,value='fixture')=>{const p=path.join(source,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,value);};
 const git=(...args)=>{const r=spawnSync('git',['-C',source,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
 for(const n of ['package-lock.json','src/lib/pokemon/purchaseLink.cjs','src/lib/pokemon/commerceContract.cjs','src/lib/pokemon/cloudTestScope.cjs','src/lib/pokemon/ebayFirestoreDeletion.cjs','src/lib/pokemon/ebayDeletionRuntime.cjs','src/lib/pokemon/ebayDeletionAuthority.cjs','src/lib/pokemon/ebayNotificationFence.cjs','cloud/pokemon/Dockerfile','private-coverage/snapshot.json','private-coverage/snapshot.sha256','commerce-backend/pokemon_index/commerce_service.py','commerce-backend/pokemon_index/commerce_loop.py','commerce-backend/pokemon_index/ebay_official.py','commerce-backend/pokemon_index/ebay_firestore_guard.py','commerce-backend/pokemon_index/ebay_deletion_guard.py'])write(n);
 for(const n of ['runtime.cjs','commerce-sidecar.cjs','catalog-artifact.cjs','asset-path.cjs','proxy-response.cjs','api-path.cjs','page-path.cjs','shopper-candidate.cjs'])write('cloud/pokemon/runtime/'+n);
 for(const n of ['.env.local','operator/session.json','commerce-backend/tests/secret.json','.github/workflows/deploy.yml'])write(n,'not-for-image');
 write('tests/commerceSamples.cjs','synthetic-design-fixture');
 git('init','-q');git('add','.');git('-c','user.name=Offline Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');const sha=git('rev-parse','HEAD');
 const compose=out=>spawnSync('python3',['-B',path.join(root,'cloud/pokemon/compose.py'),'--source',source,'--output',out],{encoding:'utf8'});
 const result=compose(output);assert.equal(result.status,0,result.stderr);
 const manifest=JSON.parse(fs.readFileSync(path.join(output,'context-manifest.json')));assert.equal(manifest.source_sha,sha);assert.equal(manifest.deployment_performed,false);
 assert.ok(manifest.files['commerce-backend/pokemon_index/commerce_loop.py']);assert.ok(manifest.files['creator/src/lib/pokemon/purchaseLink.cjs']);
 assert.equal(fs.readFileSync(path.join(output,'creator/tests/commerceSamples.cjs'),'utf8'),'synthetic-design-fixture');
 assert.ok(!Object.keys(manifest.files).some(p=>p.includes('secret')||p.includes('.env')||p.includes('.github')||p.includes('operator')));
 write('commerce-backend/pokemon_index/commerce_loop.py','uncommitted mutation');assert.notEqual(compose(path.join(temp,'dirty-output')).status,0);assert.equal(fs.existsSync(path.join(temp,'dirty-output')),false);
});
test('private CI has no cloud identity or deploy step and does not check out a second source repository',()=>{
 const workflows=fs.readdirSync(path.join(root,'.github/workflows'));assert.deepEqual(workflows,['pot-ci.yml']);
 const text=fs.readFileSync(path.join(root,'.github/workflows/pot-ci.yml'),'utf8');
 assert.match(text,/permissions:\n  contents: read/);assert.doesNotMatch(text,/id-token:|google-github-actions\/auth|gcloud|docker push|repository:|creator\.pivota\.cc|secrets\./);
 for(const name of ['checkout','orders','payments','merchant','community'])assert.equal(fs.existsSync(path.join(root,'src/app',name)),false);
});
