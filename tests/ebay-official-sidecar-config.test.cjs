'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const {spawnSync}=require('node:child_process');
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
test('disabled fixture path does not read eBay secrets or deletion guard configuration',()=>{
  const value=env();value.POKEMON_COMMERCE_EBAY_BROWSE_ENABLED='false';value.POKEMON_COMMERCE_FIXTURE='true';
  delete value.POKEMON_COMMERCE_EBAY_READ_UNTIL;delete value.POKEMON_COMMERCE_EBAY_REQUEST_BUDGET;
  for(const name of ['EBAY_CLIENT_SECRET','EBAY_DELETION_HASH_KEY','EBAY_DELETION_QUEUE_BUCKET','EBAY_DELETION_AUTHORITY_DRIVER','EBAY_DELETION_FIRESTORE_DATABASE','EBAY_SOURCE_ACCESS_APPROVAL'])
    Object.defineProperty(value,name,{get(){throw Error('disabled path read eBay configuration');}});
  const result=configure(value);assert.equal(result.mode,'synthetic_fixture');assert.ok(result.args.includes('--fixture'));
  assert.equal(result.args.includes('--allow-live-ebay-browse'),false);
});
test('actual Node args parse and wire one shared guard through Python Browse, source router, loop and lifecycle',()=>{
  const value=env(),config=configure(value),program=String.raw`
import contextlib,datetime,json,socket,sys
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,sys.argv[2])
from pokemon_index import commerce_service as service,ebay_official as official
original=official.configure_official_ebay
now=datetime.datetime.fromtimestamp(float(sys.argv[3])/1000,datetime.timezone.utc)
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
 assert list(loop.crawler.policies)==['ebay_us']
 assert loop.crawler.policies['ebay_us']['mode']=='api_only'
 assert not loop.crawler.policies['ebay_us']['photo_display_approved']
 assert create.call_args.kwargs['research_only'] is True
 sweeper.return_value.start.assert_called_once()
 sweeper.return_value.close.assert_called_once()
 print(json.dumps({'shared_guard_runtime_wiring':True,'external_network_calls':0}))
`;
  const result=spawnSync('python3',['-I','-B','-c',program,JSON.stringify(Array.from(config.args.slice(2))),path.join(root,'commerce-backend'),String(NOW)],
    {encoding:'utf8',env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1',...value,POKEMON_COMMERCE_TOKEN:'synthetic-loopback-service-token-0001'}});
  assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout.trim().split('\n').at(-1)).shared_guard_runtime_wiring,true);
});
