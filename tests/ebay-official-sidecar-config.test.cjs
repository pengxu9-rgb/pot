'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const {spawnSync}=require('node:child_process');
const {EventEmitter}=require('node:events');
const scope=require('../src/lib/pokemon/betaScope.cjs');
const {manifestForPaths}=require('../src/lib/pokemon/legacyOwnerHold.cjs');
const {commerceConfiguration,publicReadOperationAllowed}=require('../src/lib/pokemon/commerceContract.cjs');
const root=path.resolve(__dirname,'..'),file=path.join(root,'cloud/pokemon/runtime/commerce-sidecar.cjs'),local=createRequire(file),mod={exports:{}};
vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,Buffer,process,URL,Date,
  require:id=>id==='node:crypto'?{randomBytes:()=>Buffer.from('synthetic-loopback-token-only-0001')}:
    id.startsWith('../creator/')?require(path.join(root,id.slice('../creator/'.length))):local(id)});
const configure=env=>mod.exports.configuration(env,{now:NOW}),NOW=Date.parse('2026-10-26T00:00:00Z');
function env(){return {K_SERVICE:'pokemon-creator-ui-test',GOOGLE_CLOUD_PROJECT:'pivota-staging',
  POKEMON_CREATOR_TEST_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',POKEMON_CREATOR_STATE_DRIVER:'gcs',
  POKEMON_CREATOR_STATE_BUCKET:'pivota-staging-pokemon-ui-test-184498324954',POKEMON_CREATOR_STATE_NAMESPACE:'ui-synthetic',
  POKEMON_CREATOR_STATE_STARTED_AT:new Date(NOW-1000).toISOString(),POKEMON_CREATOR_STATE_EXPIRES_AT:new Date(NOW+3600000).toISOString(),
  POKEMON_COMMERCE_MANAGED_SIDECAR:'true',POKEMON_COMMERCE_FIXTURE:'false',POKEMON_COMMERCE_CRAWL_ENABLED:'false',
  POKEMON_COMMERCE_BNS_ENABLED:'false',POKEMON_COMMERCE_PSA_ENABLED:'false',POKEMON_COMMERCE_EBAY_BROWSE_ENABLED:'true',
  EBAY_PRODUCTION_APPROVED:'true',EBAY_DISPLAY_APPROVED:'true',EBAY_PERSISTENT_DATA_APPROVED:'true',
  EBAY_DELETION_COMPLIANCE_REVIEWED:'true',EBAY_DELETION_STATE_GUARD_ENABLED:'true',
  EBAY_DELETION_HASH_KEY:'synthetic-sidecar-hmac-key-only-0001',EBAY_DELETION_QUEUE_BUCKET:'synthetic-offline-queue',EBAY_DELETION_AUTHORITY_DRIVER:'firestore',EBAY_DELETION_FIRESTORE_DATABASE:'projects/pivota-prod/databases/pot-ebay-deletion',
  EBAY_CLIENT_ID:'synthetic-client-id',EBAY_CLIENT_SECRET:'synthetic-client-secret',
  EBAY_SOURCE_ACCESS_APPROVAL:'synthetic-review-reference',
  POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(NOW+300000).toISOString(),POKEMON_COMMERCE_EBAY_REQUEST_BUDGET:'4'};}
function after(args,flag){return args[args.indexOf(flag)+1];}
function betaEnv(){
  const {POKEMON_CREATOR_STATE_STARTED_AT,POKEMON_CREATOR_STATE_EXPIRES_AT,...value}=env();
  const manifest=manifestForPaths(['beta-v1/owners/'+ 'a'.repeat(64)+'/chats/00000000-0000-4000-8000-000000000001.json'],7);
  return {...value,K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_TEST_MODE:'false',
    POKEMON_CREATOR_BETA_MODE:'true',POKEMON_CREATOR_SYNTHETIC_DEMO:'false',POKEMON_CREATOR_MANUAL_RESEARCH:'false',
    POKEMON_PHYSICAL_FIXTURE_ENABLED:'false',POKEMON_COMMERCE_BNS_URL_PREVIEW:'false',
    POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:'beta-v1',POKEMON_CREATOR_STATE_MAINTENANCE:'false',
    POKEMON_CREATOR_IMAGE_DRIVER:'gcs',POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,
    POKEMON_CREATOR_IMAGE_NAMESPACE:'ui-20261013-full-ea57651c',POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,
    POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,EBAY_DELETION_QUEUE_BUCKET:'pivota-prod-pot-ebay-deletion-388293626878',
    EBAY_DELETION_LEGACY_HOLD_MANIFEST:manifest.json,EBAY_DELETION_LEGACY_HOLD_SHA256:manifest.sha256};
}
test('official sidecar provides complete separately approved API-only research routing without widening providers',()=>{
  const args=configure(env()).args;
  for(const flag of ['--allow-live-ebay-browse','--approved-source-routing','--research-only'])assert.ok(args.includes(flag));
  assert.deepEqual(Array.from(args.filter((v,i)=>args[i-1]==='--source')),['ebay_us']);
  assert.equal(after(args,'--source-route'),'ebay_us=api_only');
  assert.equal(after(args,'--source-access-approval'),'ebay_us=synthetic-review-reference');
  assert.equal(after(args,'--source-request-budget'),'4');assert.equal(after(args,'--source-window-seconds'),'300');
  for(const flag of ['--allow-live-crawl','--browser-renderer','--allow-live-buyship','--allow-live-psa','--source-partner-handoff','--source-photo-display'])assert.equal(args.includes(flag),false);
  assert.ok(!args.some(value=>value.includes('synthetic-client-secret')||value.includes('synthetic-sidecar-hmac')));
});
test('actual deletion guard and source-review reference are mandatory independent startup gates',()=>{
  for(const key of ['EBAY_DELETION_HASH_KEY','EBAY_DELETION_QUEUE_BUCKET','EBAY_DELETION_AUTHORITY_DRIVER','EBAY_DELETION_FIRESTORE_DATABASE','EBAY_SOURCE_ACCESS_APPROVAL']){
    const value=env();delete value[key];assert.throws(()=>configure(value));
  }
  for(const changes of [{EBAY_DELETION_STATE_GUARD_ENABLED:'false'},{EBAY_DELETION_COMPLIANCE_REVIEWED:'false'},
    {EBAY_DELETION_AUTHORITY_DRIVER:'gcs'},{EBAY_DELETION_FIRESTORE_DATABASE:'projects/pivota-prod/databases/price-cache'},{EBAY_DELETION_HASH_KEY:'short'},{EBAY_DELETION_QUEUE_BUCKET:'https://unexpected.invalid'},
    {EBAY_SOURCE_ACCESS_APPROVAL:'contains spaces'},{EBAY_PHOTO_DISPLAY_APPROVAL:''}])assert.throws(()=>configure({...env(),...changes}));
});
test('photo approval is a separate explicit reference and absent never implies authorization',()=>{
  const args=configure({...env(),EBAY_PHOTO_DISPLAY_APPROVAL:'synthetic-photo-review'}).args;
  assert.equal(after(args,'--source-photo-display'),'ebay_us=synthetic-photo-review');
  assert.equal(args.includes('--source-partner-handoff'),false);
});
test('official access remains incompatible with fixture, crawling, BNS and PSA enablement',()=>{
  for(const changes of [{POKEMON_COMMERCE_FIXTURE:'true'},{POKEMON_COMMERCE_CRAWL_ENABLED:'true'},
    {POKEMON_COMMERCE_BNS_ENABLED:'true'},{POKEMON_COMMERCE_PSA_ENABLED:'true'}])assert.throws(()=>configure({...env(),...changes}));
});
test('beta accepts only the approved Browse-only profile with pinned recovery and no other providers',()=>{
  const e=betaEnv(),beta=scope.betaScope(e,NOW),config=configure(e);
  assert.equal(beta.ebayReadAvailable,true);
  assert.equal(beta.readOnlyCrawl,false);
  assert.deepEqual(beta.researchSources,['ebay_us']);
  assert.equal(config.restoreEpoch,7);
  assert.deepEqual(Array.from(config.args.filter((v,i)=>config.args[i-1]==='--source')),['ebay_us']);
  for(const flag of ['--allow-live-crawl','--allow-live-buyship','--allow-live-psa','--source-partner-handoff','--allow-certificate-ocr'])
    assert.ok(!config.args.includes(flag));
  assert.equal(publicReadOperationAllowed('research',e),true);
  for(const operation of ['select','read-certificate','handoff','psa'])assert.equal(publicReadOperationAllowed(operation,e),false);
  for(const changes of [
    {K_SERVICE:'unapproved'}, {GOOGLE_CLOUD_PROJECT:'pivota-staging'}, {POKEMON_CREATOR_STATE_NAMESPACE:'beta-v2'},
    {POKEMON_COMMERCE_BETA_CRAWL:'marketplaces_readonly_v1'}, {POKEMON_SHOPIFY_CATALOG_ENABLED:'true'},
    {EBAY_DELETION_LEGACY_HOLD_SHA256:'0'.repeat(64)}, {EBAY_DELETION_QUEUE_BUCKET:'synthetic-unrelated-queue'},
    {EBAY_DELETION_BROWSE_RESTORE_EPOCH:'7'}, {EBAY_EPN_APPROVED:'true'}, {EBAY_PRODUCTION_APPROVED:'false'},
    {EBAY_DISPLAY_APPROVED:'false'}, {EBAY_PERSISTENT_DATA_APPROVED:'false'}, {EBAY_DELETION_COMPLIANCE_REVIEWED:'false'},
    {POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(NOW+91*60000).toISOString()}, {POKEMON_COMMERCE_EBAY_REQUEST_BUDGET:'21'},
  ])assert.throws(()=>configure({...e,...changes}));
});
test('expired or maintenance beta starts without a provider sidecar and keeps other beta state configuration',()=>{
  for(const changes of [{POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(NOW).toISOString()},{POKEMON_CREATOR_STATE_MAINTENANCE:'true'}]){
    const e={...betaEnv(),...changes};
    assert.equal(scope.betaScope(e,NOW).ebayReadAvailable,false);
    assert.equal(configure(e),null);
    assert.equal(mod.exports.start(root,e,{now:NOW,spawnChild(){assert.fail('provider child must stay off');}}),null);
  }
});
test('production Browse transport is restricted to the authenticated managed loopback while its window is active',()=>{
  const e={...betaEnv(),POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(Date.now()+300000).toISOString(),
    POKEMON_COMMERCE_URL:'http://127.0.0.1:8766',POKEMON_COMMERCE_TOKEN:'a'.repeat(64)};
  assert.equal(commerceConfiguration(e).url,e.POKEMON_COMMERCE_URL);
  for(const changes of [{POKEMON_COMMERCE_URL:'https://unrelated.invalid'},
    {POKEMON_COMMERCE_EBAY_READ_UNTIL:new Date(Date.now()-1).toISOString()},
    {POKEMON_COMMERCE_MANAGED_SIDECAR:'false'}])assert.throws(()=>commerceConfiguration({...e,...changes}));
});
test('the actual Pot launcher keeps OAuth credentials out of Next and only supplies the expected epoch to Python',async()=>{
  const runtimeFile=path.join(root,'cloud/pokemon/runtime/runtime.cjs'),load=createRequire(runtimeFile);
  const runtime=vm.compileFunction(fs.readFileSync(runtimeFile,'utf8'),['require','__dirname','process'],{filename:runtimeFile});
  for(const active of [true,false]){
    const value={...betaEnv(),POKEMON_NEXT_STANDALONE:'true',POKEMON_CREATOR_DEMO_ORIGIN:'http://127.0.0.1:8081'};
    if(!active)value.POKEMON_COMMERCE_EBAY_READ_UNTIL=new Date(NOW-1).toISOString();
    const children=[];
    const spawn=(command,args,options)=>{
      children.push({command,args,env:options.env});
      return new EventEmitter();
    };
    let accept;
    const ready=new Promise(resolve=>{accept=resolve;});
    const get=(url,_options,onResponse)=>{
      queueMicrotask(()=>{
        const response=Object.assign(new EventEmitter(),{statusCode:200,resume(){}});
        onResponse(response);
        if(url.endsWith('/commerce/health')){
          response.emit('data',JSON.stringify({ok:true,mode:'on_demand_research'}));
          response.emit('end');
        }
      });
      return Object.assign(new EventEmitter(),{setTimeout(){},destroy(){}});
    };
    runtime(id=>{
      if(id==='node:http')return {get,createServer:()=>({listen(_port,_host,callback){callback();accept();}})};
      if(id==='node:child_process')return {spawn};
      if(id==='../creator/src/lib/pokemon/googleState.cjs')return {
        stateConfiguration:()=>require('../src/lib/pokemon/googleState.cjs').stateConfiguration(value)
      };
      if(id==='./beta-entry/access.cjs')return {createBetaVerifier:()=>()=>assert.fail('no inbound request')};
      if(id==='./commerce-sidecar.cjs')return {start:(appRoot,env)=>mod.exports.start(appRoot,env,{now:NOW,spawnChild:spawn,httpGet:get})};
      if(id.startsWith('../creator/'))return require(path.join(root,id.slice('../creator/'.length)));
      return load(id);
    },path.dirname(runtimeFile),{env:value,execPath:process.execPath,on(){},stdout:{write(){}},exit(){assert.fail('synthetic Pot failed to start');}});
    await ready;
    assert.equal(children.length,active?2:1);
    const next=children.at(-1);
    assert.equal(next.command,process.execPath);
    for(const name of ['EBAY_CLIENT_ID','EBAY_CLIENT_SECRET','EBAY_DELETION_BROWSE_RESTORE_EPOCH'])
      assert.ok(!Object.hasOwn(next.env,name));
    assert.equal(next.env.EBAY_DELETION_LEGACY_HOLD_MANIFEST,value.EBAY_DELETION_LEGACY_HOLD_MANIFEST);
    assert.equal(next.env.EBAY_DELETION_LEGACY_HOLD_SHA256,value.EBAY_DELETION_LEGACY_HOLD_SHA256);
    assert.equal(next.env.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED,String(active));
    if(active){
      assert.equal(children[0].env.EBAY_CLIENT_ID,value.EBAY_CLIENT_ID);
      assert.equal(children[0].env.EBAY_CLIENT_SECRET,value.EBAY_CLIENT_SECRET);
      assert.equal(children[0].env.EBAY_DELETION_BROWSE_RESTORE_EPOCH,'7');
      assert.ok(!Object.hasOwn(children[0].env,'EBAY_DELETION_LEGACY_HOLD_MANIFEST'));
      assert.equal(next.env.POKEMON_COMMERCE_TOKEN,children[0].env.POKEMON_COMMERCE_TOKEN);
    }else assert.ok(!Object.hasOwn(next.env,'POKEMON_COMMERCE_TOKEN'));
  }
});
test('disabled fixture path does not read eBay secrets or deletion guard configuration',()=>{
  const value=env();value.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED='false';value.POKEMON_COMMERCE_FIXTURE='true';
  delete value.POKEMON_COMMERCE_EBAY_READ_UNTIL;delete value.POKEMON_COMMERCE_EBAY_REQUEST_BUDGET;
  for(const name of ['EBAY_CLIENT_SECRET','EBAY_DELETION_HASH_KEY','EBAY_DELETION_QUEUE_BUCKET','EBAY_DELETION_AUTHORITY_DRIVER','EBAY_DELETION_FIRESTORE_DATABASE','EBAY_SOURCE_ACCESS_APPROVAL'])
    Object.defineProperty(value,name,{get(){throw Error('disabled path read eBay configuration');}});
  const result=configure(value);assert.equal(result.mode,'synthetic_fixture');assert.ok(result.args.includes('--fixture'));
  assert.equal(result.args.includes('--allow-live-ebay-browse'),false);
});
test('actual Node args parse and wire one shared guard through Python Browse, source router, loop and lifecycle',()=>{
  const program=String.raw`
import contextlib,datetime,json,socket,sys
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,sys.argv[2])
from pokemon_index import commerce_service as service,ebay_official as official
original=official.configure_official_ebay
now=datetime.datetime.fromtimestamp(float(sys.argv[3])/1000,datetime.timezone.utc)
expected_epoch=json.loads(sys.argv[4])
def configured(*args,**kwargs):
 kwargs['now']=lambda:now
 return original(*args,**kwargs)
server=SimpleNamespace(server_port=8766,serve_forever=lambda:None)
sys.argv=['commerce_service',*json.loads(sys.argv[1])]
with patch.object(socket.socket,'connect',side_effect=AssertionError('offline startup')),patch.object(socket,'getaddrinfo',side_effect=AssertionError('offline startup')),patch.object(service,'create_server',return_value=contextlib.nullcontext(server)) as create,patch.object(service,'_DeletionSweeper') as sweeper,patch.object(official,'configure_official_ebay',side_effect=configured):
 service.main()
 loop=create.call_args.args[0]
 assert loop.deletion_guard is loop.crawler.deletion_guard is loop.crawler.api.deletion_guard
 assert loop.deletion_guard is not None
 assert loop.deletion_guard.expected_restore_epoch == expected_epoch
 assert list(loop.crawler.policies)==['ebay_us']
 assert loop.crawler.policies['ebay_us']['mode']=='api_only'
 assert not loop.crawler.policies['ebay_us']['photo_display_approved']
 assert create.call_args.kwargs['research_only'] is True
 sweeper.return_value.start.assert_called_once()
 sweeper.return_value.close.assert_called_once()
 print(json.dumps({'shared_guard_runtime_wiring':True,'external_network_calls':0}))
`;
  for(const [value,epoch] of [[env(),null],[betaEnv(),7]]){
    const start=mod.exports.start(root,value,{now:NOW,spawnChild(command,args,options){return {command,args,...options};}});
    const child=start.child;
    assert.equal(child.command,'python3');
    assert.equal(child.env.EBAY_DELETION_BROWSE_RESTORE_EPOCH,epoch===null?undefined:String(epoch));
    assert.ok(!Object.hasOwn(child.env,'EBAY_DELETION_LEGACY_HOLD_MANIFEST'));
    assert.ok(!Object.hasOwn(child.env,'EBAY_DELETION_LEGACY_HOLD_SHA256'));
    const result=spawnSync('python3',['-I','-B','-c',program,JSON.stringify(Array.from(child.args.slice(2))),
      child.cwd,String(NOW),JSON.stringify(epoch)],{encoding:'utf8',env:{PATH:process.env.PATH,...child.env}});
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout.trim().split('\n').at(-1)).shared_guard_runtime_wiring,true);
  }
});
