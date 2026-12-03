"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createReferenceLookup,referenceDeadline,peerFor}=require("../src/lib/pokemon/shopperReferenceArtwork.cjs");
const {createLiveCatalog}=require("../src/lib/pokemon/liveCatalog.cjs");
const H="a".repeat(64), revision="b".repeat(40);
const license="https://github.com/tcgdex/cards-database/blob/";
const targetId="en:T16:006/012:holo", peerId="en:T16:006/012:unverified_api_family";
const admitted={card_id:peerId,event_id:"catalog-source-image:"+H,source_ref:"https://images.pokemontcg.io/test/6_hires.png",
  identity_sha256:H,image_sha256:H,binding_scope:"source_card_reference",current_endpoint:true};
function fixtures(){
  const set={language:"en",set_code:"T16",name:"Test set",official_card_count:12,release_date:null,
    rights_reference:license+"master/LICENSE",provenance:"tcgdex-api:v2:en:sets/t16:sha256:"+H};
  const snapshot={card_id:targetId,language:"en",set_code:"T16",collector_number:"006/012",variant:"holo",name:"Pikachu",
    rarity:null,display_allowed:0,match_eligible:0,provenance:"tcgdex:"+revision+":data/Test/Test set/6.ts:sha256:"+H,
    rights_reference:license+revision+"/LICENSE"};
  const availability={schema:"pokemon.catalog-media-availability.v1",status:"missing_source_scan_evidence",evidence_basis:null,
    reason:"no exact imported source scan evidence",with_source_scans_eligible:false,source_scan_event_id:null,warnings:[],
    inspection_tier:null,current_endpoint:false,source_ref:null,image_sha256:null,live_fetch_verified:false,display_allowed:false,physical_printing_verified:false};
  const target={card:{...snapshot,attributes:{},media_availability:availability},set,discovery_facets:[],number_context:{card_id:targetId},
    source_image_facts:null,catalog_source_image:null,variants_at_number:[{variant:"unverified_api_family",card_id:peerId}],
    primary_image:{schema:"pokemon.catalog-primary-image.v1",card_id:targetId,endpoint_snapshot:snapshot,
      identity_sha256:createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(snapshot).sort(([a],[b])=>a.localeCompare(b))))).digest("hex"),
      status:"missing",reason:"no_primary_image_recorded",source_ref:null,image_sha256:null,event_id:null,basis:null,scope:null,
      current_endpoint:false,physical_printing_verified:false,price_comparable:false,automatic_offer_join_allowed:false,display_allowed:false}};
  const peer={...target,card:{...target.card,card_id:peerId,variant:"unverified_api_family",rights_reference:set.rights_reference,
    provenance:set.provenance,attributes:{source_card_ids:["t16-6"]}},primary_image:{status:"current"},
    media_evidence:{...admitted,basis:"catalog_source_reference"},catalog_source_image:{...admitted,status:"current",
    source_provider:"pokemon_tcg_data_reference",source_card_id:"test-6",endpoint_native_card_id:"t16-6"}};
  return {target,peer};
}
const candidate={GOOGLE_CLOUD_PROJECT:"pivota-prod",K_SERVICE:"pot-beta-app",K_REVISION:"pot-beta-app-shopprev-0123456789ab",
  POT_SHOPPER_CANDIDATE_ENABLED:"true",POT_SHOPPER_CANDIDATE_GRADED_SEARCH_ENABLED:"true",POT_EBAY_SEARCH_ENABLED:"true"};
test("private reference reads require the approved graded candidate and an unexpired bounded window",()=>{
  const now=Date.now(), env={...candidate,POT_SHOPPER_CANDIDATE_UNTIL:new Date(now+10000).toISOString()};
  assert.ok(referenceDeadline(env,now));
  for(const extra of [{K_SERVICE:"pot-beta"},{K_REVISION:"ordinary"},{POT_EBAY_SEARCH_ENABLED:"false"},
    {POT_BNS_SANDBOX_ORDERS_ENABLED:"true"},{POT_SHOPPER_CANDIDATE_UNTIL:new Date(now-1).toISOString()}])
    assert.equal(referenceDeadline({...env,...extra},now),0);
  assert.equal(referenceDeadline(env,now-7200000),0);
});
test("same native card reference reads its own pinned bytes, never a name-only or held variant",async()=>{
  const {target,peer}=fixtures();
  let reads=0,decoded=0;
  const lookup=createReferenceLookup({preview:async()=>{decoded++;return {body:Buffer.from("tile")};}});
  const io={signal:new AbortController().signal,readPeer:async id=>{assert.equal(id,peerId);return peer;},
    readMedia:async(id,s,ev)=>{assert.equal(id,peerId);assert.equal(ev.image_sha256,H);reads++;return {};}};
  for(let i=0;i<2;i++)assert.deepEqual(await lookup(target,io),{provider:"Pokémon TCG data",native_id:"test-6",thumbnail:"dGlsZQ=="});
  assert.equal(reads,2);assert.equal(decoded,1);
  for(const change of [p=>{p.card.name="Raichu";},p=>{p.card.rights_reference="other";},
    p=>{p.catalog_source_image.endpoint_native_card_id="t16-7";},p=>{p.catalog_source_image.image_sha256="c".repeat(64);},
    p=>{p.primary_image.status="held";},p=>{p.card.variant_dimension_hold={};},p=>{p.catalog_source_image=null;}]){
    const invalid=structuredClone(peer);change(invalid);
    assert.equal(await lookup(target,{...io,readPeer:async()=>invalid}),null);
  }
  assert.equal(await lookup({...target,source_scan_hold:true},io),null);
  assert.equal(await lookup({...target,variants_at_number:[]},io),null);
  assert.equal(reads,2);
  await assert.rejects(lookup(target,{...io,readMedia:async()=>{throw Error("catalog_timeout");}}),/catalog_timeout/);
  await assert.rejects(lookup(target,{...io,signal:AbortSignal.abort()}),{name:"AbortError"});
  assert.equal(peerFor(peer),null);
});
test("retrying an individual detail preserves the same visible reference as its artwork batch",async t=>{
  const env={...candidate,POT_SHOPPER_CANDIDATE_UNTIL:new Date(Date.now()+60000).toISOString()};
  const saved=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  t.after(()=>{for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  const {target}=fixtures();
  const options={baseUrl:"https://pokemon-commerce-index-test.us-west1.run.app",getIdToken:async()=>"reader",
    fetchImpl:async()=>Response.json(target),imageDelivery:{driver:"gcs"},imageStore:{read(){throw Error("No image read expected");}}};
  const catalog=createLiveCatalog(options);
  assert.equal((await catalog.cards([targetId],undefined,{artwork:true})).rows[0].detail.reference_lookup_available,true);
  assert.equal((await catalog.card(targetId)).reference_lookup_available,true);
  await assert.rejects(createLiveCatalog({...options,imageDelivery:{driver:"remote"}}).referenceArtwork(targetId),{code:"catalog_access_denied"});
  delete process.env.POT_SHOPPER_CANDIDATE_ENABLED;
  assert.equal((await catalog.card(targetId)).reference_lookup_available,undefined);
  await assert.rejects(catalog.referenceArtwork(targetId),{code:"catalog_access_denied"});
});
test("an eligible tile requests only its card ID, displays a bound thumbnail and labels its source",async t=>{
  const mount=require("./helpers/shopifyBuyingUiHarness.cjs"), calls=[];
  const ui=mount("../live/ReferenceArtwork.tsx",{id:targetId,identity:H,name:"Pikachu"},{
    "../../pokemonClient":{pokemonApi:(operation,body,signal)=>new Promise(resolve=>calls.push({operation,body,signal,resolve}))},
  });
  t.after(()=>ui.dispose());
  assert.equal(calls.length,1);assert.equal(calls[0].operation,"catalog/card");
  assert.deepEqual(Object.keys(calls[0].body),["reference_artwork_card_id"]);
  assert.equal(calls[0].body.reference_artwork_card_id,targetId);
  const result={schema:"pokemon.private-reference-thumbnail.v1",card_id:targetId,identity_sha256:H,
    reference:{provider:"Pokémon TCG data",native_id:"test-6",thumbnail:"dGlsZQ=="}};
  calls[0].resolve(result);await new Promise(setImmediate);ui.update({});
  assert.equal(ui.find(e=>e.type==="img")[0].props.src,"data:image/webp;base64,dGlsZQ==");
  assert.match(ui.html,/Pokémon TCG data reference/);assert.match(ui.html,/Finish and edition unverified/);
  const wrong=mount("../live/ReferenceArtwork.tsx",{id:targetId,identity:H,name:"Pikachu"},{
    "../../pokemonClient":{pokemonApi:async()=>({...result,card_id:peerId})},
  });
  t.after(()=>wrong.dispose());await new Promise(setImmediate);wrong.update({});
  assert.equal(wrong.find(e=>e.type==="img").length,0);assert.match(wrong.html,/Retry artwork/);
});
test("reference POST uses only the private candidate gateway and its authenticated loopback route",()=>{
  const {candidateRequest,candidateBody,APP_HOST}=require("../cloud/pokemon/runtime/shopper-candidate.cjs");
  const {requestAllowed}=require("../src/lib/pokemon/demoGuard.cjs");
  const path="/api/creator-agent/pokemon-collector/catalog/card",now=Date.now();
  const bytes=Buffer.from(JSON.stringify({reference_artwork_card_id:targetId}));
  const req={method:"POST",url:path,headers:{host:APP_HOST,"content-length":String(bytes.length)}};
  assert.equal(candidateRequest(req,APP_HOST,now+5000,now,true),true);
  assert.equal(candidateBody(bytes,path,false,true),true);
  assert.equal(candidateRequest({...req,headers:{...req.headers,host:"pot-beta-app-388293626878.us-west1.run.app"}},APP_HOST,now+5000,now,true),false);
  assert.equal(candidateRequest(req,APP_HOST,now-1,now,true),false);
  const internal="http://127.0.0.1:3111";
  const env={POKEMON_CREATOR_DEMO_ENABLED:"true",POKEMON_CREATOR_DEMO_ORIGIN:internal};
  const headers=new Headers({host:"127.0.0.1:3111",origin:internal,"x-collector-intent":"decision","content-type":"application/json"});
  assert.equal(requestAllowed(headers,env),true);
  headers.set("host",APP_HOST);assert.equal(requestAllowed(headers,env),false);
});
