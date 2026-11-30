'use strict';
// Private-beta Buy&Ship sandbox quote previews (product owner, 2026-11-21): one closed mode, pinned to Buy&Ship's sandbox and
// to Pot's egress relay, for SNKRDUNK and Mercari listings only. Every other beta guard stays as it was.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const scope=require('../src/lib/pokemon/betaScope.cjs'),contract=require('../src/lib/pokemon/commerceContract.cjs');
const sidecar=(()=>{const file=path.resolve(__dirname,'../cloud/pokemon/runtime/commerce-sidecar.cjs'),local=require('node:module').createRequire(file),m={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:m,exports:m.exports,Buffer,process,URL,Date,
    require:id=>id==='node:crypto'?{randomBytes:()=>Buffer.from('synthetic-loopback-token-only-0001')}:
      id.startsWith('../creator/')?require(path.resolve(__dirname,'..',id.slice('../creator/'.length))):local(id)});
  return {configuration:(...args)=>{const v=m.exports.configuration(...args);return v?JSON.parse(JSON.stringify(v)):v;}};})();
const RELAY='https://pot-bns-egress-388293626878.us-west1.run.app',UAT='https://u2p-api-uat.buyandship.ai';
function base(mode){return {K_SERVICE:scope.SERVICE,GOOGLE_CLOUD_PROJECT:scope.PROJECT,POKEMON_CREATOR_BETA_MODE:'true',POKEMON_CREATOR_GOOGLE_ONLY:'true',
  POKEMON_CREATOR_STATE_DRIVER:'gcs',POKEMON_CREATOR_STATE_BUCKET:scope.STATE_BUCKET,POKEMON_CREATOR_STATE_NAMESPACE:'beta-v1',POKEMON_CREATOR_IMAGE_DRIVER:'gcs',
  POKEMON_CREATOR_IMAGE_BUCKET:scope.IMAGE_BUCKET,POKEMON_CREATOR_IMAGE_NAMESPACE:'ui-20261013-full-ea57651c',POKEMON_CREATOR_CATALOG_URL:scope.CATALOG_URL,
  POKEMON_CREATOR_CATALOG_AUDIENCE:scope.CATALOG_AUDIENCE,...Object.fromEntries(['POKEMON_CREATOR_TEST_MODE','POKEMON_CREATOR_SYNTHETIC_DEMO','POKEMON_CREATOR_MANUAL_RESEARCH',
    'POKEMON_PHYSICAL_FIXTURE_ENABLED','POKEMON_COMMERCE_FIXTURE','POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW'].map(k=>[k,'false'])),
  POKEMON_COMMERCE_MANAGED_SIDECAR:'true',POKEMON_COMMERCE_CRAWL_ENABLED:'true',POKEMON_COMMERCE_BETA_CRAWL:mode};}
// What the parent process and the sidecar see; Next sees the same without the four Buy&Ship keys.
function full(){return {...base('bns_sandbox_preview_v1'),BNS_PARTNER_BASE_URL:UAT,BNS_PARTNER_CLIENT_ID:'synthetic-client-id',
  BNS_PARTNER_CLIENT_SECRET:'synthetic-client-secret',BNS_EGRESS_RELAY_URL:RELAY};}
const flagValues=(args,flag)=>args.filter((v,i)=>args[i-1]===flag);

test('the sandbox mode is a beta crawl mode over SNKRDUNK and Mercari with the Buy&Ship flags still off',()=>{
  for(const e of [full(),base('bns_sandbox_preview_v1')]){
    const beta=scope.betaScope(e);
    assert.equal(beta.bnsSandboxPreview,true);assert.equal(beta.readOnlyCrawl,true);assert.equal(beta.manualMercariHandoff,false);
    assert.deepEqual(beta.researchSources,['snkrdunk','mercari']);
  }
  for(const key of ['POKEMON_COMMERCE_BNS_ENABLED','POKEMON_COMMERCE_BNS_URL_PREVIEW','POKEMON_COMMERCE_PSA_ENABLED','POKEMON_COMMERCE_FIXTURE'])
    assert.throws(()=>scope.betaScope({...full(),[key]:'true'}),/invalid_beta_configuration/,key);
});

test('when present, the Buy&Ship settings must name the sandbox and Pot\'s relay; a quote database is never allowed',()=>{
  for(const [key,value] of [['BNS_PARTNER_BASE_URL','https://api.buyandship.ai'],['BNS_PARTNER_BASE_URL',UAT+'/'],['BNS_PARTNER_BASE_URL','http://u2p-api-uat.buyandship.ai'],
      ['BNS_EGRESS_RELAY_URL','https://evil.example'],['BNS_EGRESS_RELAY_URL',RELAY+'/'],['BNS_EGRESS_RELAY_URL','http://pot-bns-egress-1.run.app'],
      ['BNS_EGRESS_RELAY_URL','https://pot-bns-egress-999999999999.us-west1.run.app'],
      // Next holds the sidecar's loopback settings and must never hold a Buy&Ship key beside them.
      ['POKEMON_COMMERCE_URL','http://127.0.0.1:8766'],['POKEMON_COMMERCE_TOKEN','a'.repeat(64)],
      ['POKEMON_COMMERCE_QUOTE_DB','/tmp/q.db'],['PSA_API_TOKEN','x']])
    assert.throws(()=>scope.betaScope({...full(),[key]:value}),/invalid_beta_configuration/,key+'='+value);
});

test('Next\'s own environment (loopback settings, no Buy&Ship keys) is accepted in the sandbox mode',()=>{
  const next={...base('bns_sandbox_preview_v1'),POKEMON_COMMERCE_URL:'http://127.0.0.1:8766',POKEMON_COMMERCE_TOKEN:'a'.repeat(64)};
  assert.equal(scope.betaScope(next).bnsSandboxPreview,true);
  for(const key of ['BNS_PARTNER_BASE_URL','BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET','BNS_EGRESS_RELAY_URL'])
    assert.throws(()=>scope.betaScope({...next,[key]:full()[key]}),/invalid_beta_configuration/,key);
});

test('other beta modes still refuse every Buy&Ship setting',()=>{
  for(const mode of ['mercari_manual_readonly_v1','snkrdunk_readonly_v1','marketplaces_readonly_v1'])
    for(const key of ['BNS_PARTNER_BASE_URL','BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET','BNS_EGRESS_RELAY_URL'])
      assert.throws(()=>scope.betaScope({...base(mode),[key]:key==='BNS_PARTNER_BASE_URL'?UAT:key==='BNS_EGRESS_RELAY_URL'?RELAY:'x'}),/invalid_beta_configuration/,mode+' '+key);
});

test('the sidecar starts the bounded research-only service with the URL preview and the sandbox flag',()=>{
  const s=sidecar.configuration(full()),a=s.args;
  assert.deepEqual(flagValues(a,'--source'),['snkrdunk','mercari']);
  assert.deepEqual(flagValues(a,'--source-route'),['snkrdunk=crawl_only','mercari=crawl_only']);
  assert.deepEqual(flagValues(a,'--source-partner-handoff'),['snkrdunk=user-private-bns-sandbox-20261121','mercari=user-private-bns-sandbox-20261121']);
  assert.deepEqual(flagValues(a,'--source-photo-display'),['snkrdunk=user-private-photos-20261030']);
  for(const flag of ['--research-only','--research-action-budget','--approved-source-routing','--allow-live-crawl','--allow-live-buyship','--buyship-url-preview','--beta-bns-sandbox-preview'])
    assert.ok(a.includes(flag),flag);
  for(const flag of ['--mercari-manual-handoff','--quote-db','--allow-live-psa','--allow-live-ebay-browse','--browser-renderer','--fixture'])assert.equal(a.includes(flag),false,flag);
  assert.equal(flagValues(a,'--source-request-budget')[0],'12');assert.equal(flagValues(a,'--source-window-seconds')[0],'70');
  assert.ok(!a.some(v=>v.includes('synthetic-client')),'credentials never go in arguments');
});

test('the sidecar refuses the mode without sandbox access through the relay',()=>{
  for(const key of ['BNS_PARTNER_BASE_URL','BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET','BNS_EGRESS_RELAY_URL']){
    const e=full();delete e[key];assert.throws(()=>sidecar.configuration(e),/bns_sandbox_preview_requires_sandbox_relay_access/,key);
  }
  for(const key of ['BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET'])
    assert.throws(()=>sidecar.configuration({...full(),[key]:''}),/bns_sandbox_preview_requires_sandbox_relay_access/,key);
});

test('select and handoff are routed only in the two beta handoff modes',()=>{
  for(const op of ['select','handoff'])assert.equal(contract.publicReadOperationAllowed(op,full()),true,op);
  for(const op of ['recheck-handoff','psa','order','payment'])assert.equal(contract.publicReadOperationAllowed(op,full()),false,op);
  for(const mode of ['snkrdunk_readonly_v1','marketplaces_readonly_v1'])for(const op of ['select','handoff'])
    assert.equal(contract.publicReadOperationAllowed(op,base(mode)),false,mode+' '+op);
});

test('the current manual Mercari mode starts exactly as before',()=>{
  const a=sidecar.configuration(base('mercari_manual_readonly_v1')).args;
  assert.deepEqual(flagValues(a,'--source'),['snkrdunk','mercari']);
  assert.ok(a.includes('--mercari-manual-handoff'));
  for(const flag of ['--allow-live-buyship','--buyship-url-preview','--beta-bns-sandbox-preview','--source-partner-handoff'])assert.equal(a.includes(flag),false,flag);
  assert.equal(scope.betaScope(base('mercari_manual_readonly_v1')).bnsSandboxPreview,false);
});

test('the parent runtime routes select and handoff for the sandbox mode',()=>{
  const source=fs.readFileSync(path.resolve(__dirname,'../cloud/pokemon/runtime/runtime.cjs'),'utf8');
  assert.match(source,/\(beta\.manualMercariHandoff\|\|beta\.bnsSandboxPreview\)&&commerce&&\["\/api\/creator-agent\/pokemon-collector\/commerce\/select","\/api\/creator-agent\/pokemon-collector\/commerce\/handoff"\]/);
  // Every protected setting must be removed before the Next process starts.
  const removed=source.match(/for \(const key of (\[[^\]\n]*\])\)\n  delete nextEnv\[key\];/);
  assert.ok(removed);
  const names=JSON.parse(removed[1]);
  for(const key of ['PSA_API_TOKEN','BNS_PARTNER_BASE_URL','BNS_PARTNER_CLIENT_ID','BNS_PARTNER_CLIENT_SECRET',
    'BNS_EGRESS_RELAY_URL','POKEMON_COMMERCE_QUOTE_DB','POT_BNS_REVIEW_SIGNING_KEY'])assert.ok(names.includes(key),key);
});
