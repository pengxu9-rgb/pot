'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..'),DRIVER=path.join(ROOT,'scripts/check-ebay-deletion-image.py');
const PYTHON=spawnSync('python3',['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).stdout.trim();
const BASE_ID='sha256:'+'a'.repeat(64),IMAGE_ID='sha256:'+'b'.repeat(64);
const BASE_REF='node@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392';
const FILES=['Dockerfile','cloud/ebay-deletion/service.cjs', 'cloud/ebay-deletion/firestore-service.cjs','cloud/ebay-deletion/admin.cjs','src/lib/pokemon/conversationNavigation.cjs',
 'src/lib/pokemon/ebayDeletion.cjs','src/lib/pokemon/ebayDeletionScope.cjs','src/lib/pokemon/ebayDeletionStore.cjs','src/lib/pokemon/ebayStateProvenance.cjs','src/lib/pokemon/ebayDeletionAuthority.cjs', 'src/lib/pokemon/ebayNotificationFence.cjs', 'src/lib/pokemon/ebayFirestoreDeletion.cjs', 'src/lib/pokemon/ebayDeletionRuntime.cjs',
 'src/lib/pokemon/googleObjectBackend.cjs'].sort();

// This executable only records/returns synthetic Docker responses. It never
// connects to a daemon or invokes any real Docker binary, even on an installed host.
const fakeDocker=String.raw`import json,os,pathlib,sys
args=sys.argv[1:]
record={'args':args,'env':{k:os.environ[k] for k in ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_BUILDKIT','BUILDX_BUILDER','BUILDKIT_HOST'] if k in os.environ}}
actual=args[2:] if args[:1]==['--host'] else args
if actual[:1]==['build']:
 context=pathlib.Path(actual[-1]);record['context_files']=sorted(str(p.relative_to(context)) for p in context.rglob('*') if p.is_file())
with open(os.environ['FAKE_DOCKER_LOG'],'a') as log:log.write(json.dumps(record)+'\n')
scenario=os.environ.get('FAKE_SCENARIO','')
if actual[:2]==['context','inspect']:
 if scenario=='bad_context':print('not json');sys.exit(0)
 if scenario=='context_error':print('synthetic endpoint credential',file=sys.stderr);sys.exit(1)
 print(json.dumps(os.environ.get('FAKE_CONTEXT_HOST','unix:///var/run/docker.sock')));sys.exit(0)
if actual==['info']:sys.exit(1 if scenario=='daemon_missing' else 0)
if actual[:2]==['image','inspect']:
 if actual[-1]=='{{json .Config.Cmd}}':
  print(json.dumps(['node','wrong.cjs'] if scenario=='wrong_command' else ['node','cloud/ebay-deletion/service.cjs']));sys.exit(0)
 if actual[2].startswith('node@sha256:'):
  if scenario=='missing_base':sys.exit(1)
  if scenario=='bad_base_metadata':print(json.dumps({'id':None,'os':'linux','arch':'amd64'}));sys.exit(0)
  print(json.dumps({'id':'sha256:'+'a'*64,'os':'windows' if scenario=='windows_base' else 'linux','arch':'arm64' if scenario=='arm_base' else 'amd64'}));sys.exit(0)
 print('sha256:'+'b'*64);sys.exit(0)
if actual[:1]==['build']:sys.exit(1 if scenario=='build_failure' else 0)
if actual[:1]==['run']:
 if '--detach' in actual:print('synthetic-container');sys.exit(0)
 sys.exit(1 if scenario=='smoke_failure' else 0)
if actual[:1]==['exec']:
 print(json.dumps({'passed':scenario!='default_command_failure','default_cmd':True,'challenge':True,'bad_parameters':True}));sys.exit(0)
if actual[:1]==['rm']:sys.exit(1 if scenario=='cleanup_failure' else 0)
sys.exit(99)
`;
function run(t,{scenario='',env={},noDocker=false,invalidPin=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pot-ebay-driver-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 if(!noDocker){const fake=path.join(dir,'docker');fs.writeFileSync(fake,'#!'+PYTHON+'\n'+fakeDocker,{mode:0o700});}
 let driver=DRIVER;
 if(invalidPin){
  const repo=path.join(dir,'repo');driver=path.join(repo,'scripts/check-ebay-deletion-image.py');fs.mkdirSync(path.dirname(driver),{recursive:true});fs.copyFileSync(DRIVER,driver);
  for(const name of FILES){const relative=name==='Dockerfile'?'cloud/ebay-deletion/Dockerfile':name,target=path.join(repo,relative);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(ROOT,relative),target);}
  const dockerfile=path.join(repo,'cloud/ebay-deletion/Dockerfile');fs.writeFileSync(dockerfile,fs.readFileSync(dockerfile,'utf8').replace(BASE_REF,'node:latest'));
 }
 const log=path.join(dir,'calls.ndjson'),output=path.join(dir,'status.json');
 const result=spawnSync(PYTHON,[driver,'--output',output],{encoding:'utf8',timeout:15000,
  env:{PATH:dir,FAKE_DOCKER_LOG:log,FAKE_SCENARIO:scenario,...env}});
 assert.equal(result.error,undefined,result.error?.message);assert.ok(fs.existsSync(output),result.stderr);
 return {status:result.status,value:JSON.parse(fs.readFileSync(output,'utf8')),stdout:result.stdout,stderr:result.stderr,
  calls:fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[]};
}
const actual=call=>call.args[0]==='--host'?call.args.slice(2):call.args;
const mutating=calls=>calls.filter(c=>['build','run','pull','push'].includes(actual(c)[0]));

test('container driver honestly records runtime unavailable when no executable exists',t=>{
 const r=run(t,{noDocker:true});assert.equal(r.status,2);assert.equal(r.value.blocker,'CONTAINER_RUNTIME_UNAVAILABLE');
 assert.equal(r.value.container_build,'not_run');assert.equal(r.value.container_smoke,'not_run');assert.deepEqual(r.calls,[]);
});
test('container driver rejects remote/ambiguous DOCKER_HOST without contacting any daemon or exposing endpoint values',t=>{
 for(const host of ['ssh://synthetic-user:synthetic-password@remote.invalid','tcp://127.0.0.1:2375','https://remote.invalid',
  'unix://remote/var/run/docker.sock','unix:/var/run/docker.sock','unix:////remote/docker.sock',
  'unix:///tmp/../docker.sock','unix:///var/run/docker.sock?remote=1','unix:///var/run/docker.sock#remote']){
  const r=run(t,{env:{DOCKER_HOST:host}});assert.equal(r.status,2);assert.equal(r.value.blocker,'CONTAINER_REMOTE_ENDPOINT_NOT_ALLOWED');
  assert.deepEqual(r.calls,[]);assert.ok(!r.stdout.includes(host));assert.ok(!r.stderr.includes(host));
 }
});
test('remote context is rejected before info, cached-image inspection, build or run',t=>{
 for(const host of ['ssh://remote.invalid','tcp://127.0.0.1:2375','unix://remote/var/run/docker.sock']){
  const r=run(t,{env:{DOCKER_CONTEXT:'synthetic-remote',FAKE_CONTEXT_HOST:host,DOCKER_HOST:'unix:///var/run/docker.sock'}});
  assert.equal(r.status,2);assert.equal(r.value.blocker,'CONTAINER_REMOTE_ENDPOINT_NOT_ALLOWED');assert.equal(r.calls.length,1);
  assert.deepEqual(actual(r.calls[0]).slice(0,2),['context','inspect']);assert.deepEqual(mutating(r.calls),[]);
 }
});
test('missing cached pinned base blocks without any implicit build or pull',t=>{
 const r=run(t,{scenario:'missing_base'});assert.equal(r.status,2);assert.equal(r.value.blocker,'BASE_IMAGE_NOT_CACHED');
 assert.equal(r.value.base_image_reference,BASE_REF);assert.equal(r.value.container_build,'not_run');assert.deepEqual(mutating(r.calls),[]);
 assert.deepEqual(actual(r.calls.at(-1)).slice(0,3),['image','inspect',BASE_REF]);
});
test('cached base must actually be Linux amd64 with a valid immutable image ID',t=>{
 for(const scenario of ['arm_base','windows_base','bad_base_metadata']){
  const r=run(t,{scenario});assert.equal(r.status,2);assert.equal(r.value.blocker,scenario==='bad_base_metadata'?'CONTAINER_BASE_METADATA_INVALID':'BASE_IMAGE_PLATFORM_NOT_CACHED');
  assert.deepEqual(mutating(r.calls),[]);assert.equal(r.value.container_build,'not_run');
 }
});
test('cached local path pins the daemon/base and retains all offline smoke restrictions',t=>{
 const endpoint='unix:///var/run/docker.sock',r=run(t,{env:{DOCKER_HOST:endpoint,BUILDX_BUILDER:'unapproved-remote',BUILDKIT_HOST:'tcp://remote.invalid:1234',NODE_IMAGE:'unapproved.invalid/node:latest',DOCKER_BUILDKIT:'1'}});
 assert.equal(r.status,0,r.stderr);assert.equal(r.value.container_build,'passed');assert.equal(r.value.container_smoke,'passed');
 assert.equal(r.value.container_default_cmd,'passed');
 assert.equal(r.value.base_image_id,BASE_ID);assert.equal(r.value.image_id,IMAGE_ID);assert.equal(r.value.deployment_performed,false);
 for(const call of r.calls.slice(1)){
  assert.deepEqual(call.args.slice(0,2),['--host',endpoint]);assert.deepEqual(call.env,{DOCKER_BUILDKIT:'0'});
 }
 const build=r.calls.find(c=>actual(c)[0]==='build'),args=actual(build);
 assert.ok(args.includes('--pull=false'));assert.equal(args[args.indexOf('--network')+1],'none');assert.equal(args[args.indexOf('--platform')+1],'linux/amd64');
 assert.equal(args[args.indexOf('--build-arg')+1],'NODE_IMAGE='+BASE_ID);assert.deepEqual(build.context_files,FILES);
 assert.ok(!JSON.stringify(r.calls).includes('unapproved.invalid/node'));
 const defaultCmd=actual(r.calls.find(c=>actual(c)[0]==='run'&&actual(c).includes('--detach')));
 assert.equal(defaultCmd.at(-1),IMAGE_ID);assert.ok(!defaultCmd.includes('--entrypoint'));assert.ok(!defaultCmd.includes('--mount'));
 assert.ok(!defaultCmd.some(v=>v.startsWith('NODE_OPTIONS=')));assert.equal(defaultCmd[defaultCmd.indexOf('--network')+1],'none');
 assert.ok(r.calls.some(c=>actual(c)[0]==='exec'));assert.ok(r.calls.some(c=>actual(c)[0]==='rm'));
 const smoke=actual(r.calls.find(c=>actual(c)[0]==='run'&&actual(c).includes('--entrypoint')));assert.equal(smoke[smoke.indexOf('--network')+1],'none');assert.equal(smoke[smoke.indexOf('--platform')+1],'linux/amd64');
 assert.ok(smoke.includes('--pull=never'));assert.equal(smoke.at(-2),IMAGE_ID);
 for(const flag of ['--read-only','--cap-drop','--security-opt','--pids-limit','--tmpfs'])assert.ok(smoke.includes(flag));
 assert.equal(smoke[smoke.indexOf('--cap-drop')+1],'ALL');assert.equal(smoke[smoke.indexOf('--security-opt')+1],'no-new-privileges');
 assert.ok(smoke.filter((v,i)=>smoke[i-1]==='--mount').every(v=>v.endsWith(',readonly')));
 assert.ok(r.calls.every(c=>!['pull','push'].includes(actual(c)[0])));
});
test('explicit local context has precedence over local host override and is pinned for all engine actions',t=>{
 const endpoint='unix:///private/tmp/approved-docker.sock';const r=run(t,{env:{DOCKER_CONTEXT:'approved-local',DOCKER_HOST:'unix:///var/run/docker.sock',FAKE_CONTEXT_HOST:endpoint}});
 assert.equal(r.status,0,r.stderr);assert.ok(r.calls.slice(1).every(c=>c.args[1]===endpoint));
 assert.ok(r.calls.slice(1).every(c=>c.env.DOCKER_CONTEXT===undefined&&c.env.DOCKER_HOST===undefined));
});
test('malformed/unavailable context or daemon cannot fall back into a build',t=>{
 for(const scenario of ['bad_context','context_error','daemon_missing']){
  const r=run(t,{scenario});assert.equal(r.status,2);assert.equal(r.value.blocker,scenario==='daemon_missing'?'CONTAINER_DAEMON_UNAVAILABLE':'CONTAINER_PREFLIGHT_FAILED');
  assert.deepEqual(mutating(r.calls),[]);assert.ok(!r.stdout.includes('synthetic endpoint credential'));assert.ok(!r.stderr.includes('synthetic endpoint credential'));
 }
});
test('an unpinned Dockerfile is rejected even if a NODE_IMAGE override is supplied',t=>{
 const r=run(t,{invalidPin:true,env:{NODE_IMAGE:BASE_REF}});assert.equal(r.status,2);assert.equal(r.value.blocker,'CONTAINER_BASE_PIN_INVALID');assert.deepEqual(mutating(r.calls),[]);
});
test('build and smoke failures retain distinct truthful acceptance states',t=>{
 const build=run(t,{scenario:'build_failure'});assert.equal(build.status,1);assert.equal(build.value.container_build,'failed');assert.equal(build.value.container_smoke,'not_run');
 assert.equal(build.value.blocker,'CONTAINER_BUILD_OR_SMOKE_FAILED');assert.ok(!build.calls.some(c=>actual(c)[0]==='run'));
 const smoke=run(t,{scenario:'smoke_failure'});assert.equal(smoke.status,1);assert.equal(smoke.value.container_build,'passed');assert.equal(smoke.value.container_smoke,'failed');assert.equal(smoke.value.blocker,'CONTAINER_BUILD_OR_SMOKE_FAILED');
});
test('default CMD must be retained and pass both challenge probes before fixture smoke',t=>{
 const wrong=run(t,{scenario:'wrong_command'});
 assert.equal(wrong.status,1);assert.equal(wrong.value.container_default_cmd,'failed');
 assert.equal(wrong.value.container_smoke,'not_run');assert.ok(!wrong.calls.some(c=>actual(c)[0]==='run'));
 const failed=run(t,{scenario:'default_command_failure'});
 assert.equal(failed.status,1);assert.equal(failed.value.container_default_cmd,'failed');
 assert.equal(failed.value.container_build,'passed');assert.equal(failed.value.container_smoke,'not_run');
 assert.ok(failed.calls.some(c=>actual(c)[0]==='rm'));assert.ok(!failed.calls.some(c=>actual(c).includes('--entrypoint')));
 const cleanup=run(t,{scenario:'cleanup_failure'});
 assert.equal(cleanup.status,1);assert.equal(cleanup.value.container_default_cmd,'failed');
 assert.equal(cleanup.value.container_smoke,'not_run');
});
