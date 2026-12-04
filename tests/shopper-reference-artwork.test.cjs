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
  assert.match(ui.html,/Pokémon TCG data reference/);assert.doesNotMatch(ui.html,/finish and edition unverified|does not verify/i);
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

const scrydexSources = require("../src/lib/pokemon/privateReferenceTiles/scrydex-sources.json");
const reviewedSets = [
  ["2014XY","005/012","holo_mcdonalds","mcd14-5"],
  ["2015XY","006/012","holo","mcd15-6"],
  ["2017SM","005/012","holo","mcd17-5"],
  ["2018SM","004/012","holo","mcd18-4"],
];
function promoDetails([setCode, number, finish, sourceId]) {
  const {target,peer} = fixtures(), source = scrydexSources.find(row => row.source_id === sourceId);
  const setName = "McDonald's Collection "+setCode.slice(0,4);
  const localNumber = String(Number(number.split("/")[0]));
  const nativeId = setCode.toLowerCase()+"-"+localNumber;
  const apiPin="tcgdex-api:v2:en:sets/"+setCode.toLowerCase()+":sha256:"+H;
  const familyId = ["en",setCode,number,"unverified_api_family"].join(":");
  for (const [detail,variant] of [[target,finish],[peer,"unverified_api_family"]]) {
    const cardId = ["en",setCode,number,variant].join(":");
    detail.card = {...detail.card,card_id:cardId,variant,set_code:setCode,collector_number:number,
      provenance:detail===peer ? apiPin : "tcgdex:"+revision+":data/McDonald's Collection/"+setName+"/"+localNumber+".ts:sha256:"+H,
      attributes:detail===peer ? {source_card_ids:[nativeId],printing_variant_unresolved:true} : {}};
    detail.set = {...detail.set,set_code:setCode,name:setName,provenance:apiPin};
    detail.primary_image = {status:"missing",reason:"no_primary_image_recorded",identity_sha256:source.targets[cardId]};
    detail.media_evidence = null;
    detail.catalog_source_image = null;
    detail.variants_at_number = [{card_id:familyId,variant:"unverified_api_family"}];
  }
  return {target,peer};
}

test("all eight reviewed Pikachu printings show their own edition-neutral source-card thumbnail",async()=>{
  const sharp = require("sharp"), ids = new Set(), digests = new Set();
  const lookup = createReferenceLookup();
  for (const spec of reviewedSets) {
    const {target,peer} = promoDetails(spec), sourceId = spec[3];
    for (const card of [target,peer]) {
      const result = await lookup(card, {signal:AbortSignal.timeout(2000),
        readPeer:async id=>{assert.equal(id,peer.card.card_id);return peer;},
        readMedia:async()=>assert.fail("no additional image reads for a packaged reference")});
      assert.equal(result?.provider,"Scrydex");
      assert.equal(result.native_id,sourceId);
      assert.equal(result.source_url,"https://scrydex.com/pokemon/cards/pikachu/"+sourceId);
      const bytes = Buffer.from(result.thumbnail,"base64");
      const image = await sharp(bytes).raw().toBuffer({resolveWithObject:true});
      assert.ok(image.info.height>image.info.width && image.info.width>=300 && image.info.width<=360 && image.info.height<=512);
      const hash = createHash("sha256").update(bytes).digest("hex");
      assert.equal(hash,scrydexSources.find(row=>row.source_id===sourceId).thumbnail_sha256);
      ids.add(card.card.card_id);digests.add(hash);
    }
  }
  assert.equal(ids.size,8);
  assert.deepEqual(new Set(scrydexSources.flatMap(source=>Object.keys(source.targets))),ids);
  assert.equal(digests.size,4);
});

test("reviewed thumbnails require the current target, eligible variant and current confirmed family",async()=>{
  const lookup=createReferenceLookup(), {target,peer}=promoDetails(reviewedSets[0]);
  const read=(card,family=peer)=>lookup(card,{signal:new AbortController().signal,readPeer:async()=>family,
    readMedia:async()=>assert.fail("unexpected catalog image read")});
  for (const change of [r=>{r.card.card_id=r.card.card_id.replace("2014XY","2015XY");},
    r=>{r.primary_image.identity_sha256=H;},r=>{r.set.name="French release";},
    r=>{r.card.variant="unknown";r.card.card_id=r.card.card_id.replace(/:[^:]+$/,":unknown");delete r.primary_image.identity_sha256;},
    r=>{r.card.name="Raichu";}, r=>{r.card.language="ja";},r=>{r.card.collector_number="006/012";},
    r=>{r.source_scan_hold=true;},r=>{r.card.variant_dimension_hold={};},r=>{r.card.title_review={};},
    r=>{r.card.attributes.identity_review_required=true;},r=>{r.primary_image.status="held";},
    r=>{r.primary_image.status="current";}]) {
    for(const detail of [target,peer]) {
      const wrong=structuredClone(detail);change(wrong);
      assert.equal(await read(wrong),null);
    }
  }
  assert.equal(await read({...target,variants_at_number:[]}),null);
  for(const change of [r=>{r.primary_image.status="held";},r=>{r.card.variant_dimension_hold={};},
    r=>{r.card.attributes.source_card_ids=["2014xy-6"];},r=>{r.primary_image.identity_sha256=H;},
    r=>{r.card.card_id=target.card.card_id;}]) {
    const wrong=structuredClone(peer);change(wrong);
    assert.equal(await read(target,wrong),null);
  }
  // A new admissible source on the current family takes precedence.
  const current=structuredClone(peer);
  const evidence={...admitted,card_id:peer.card.card_id};
  current.primary_image.status="current";
  current.media_evidence={...evidence,basis:"catalog_source_reference"};
  current.catalog_source_image={...evidence,status:"current",source_provider:"tcgdex",source_card_id:"2014xy-5"};
  const updated=await createReferenceLookup({preview:async()=>({body:Buffer.from("fresh")})})(target,{
    signal:new AbortController().signal,readPeer:async()=>current,readMedia:async()=>({})});
  assert.equal(updated.provider,"TCGdex");
});

test("the private source thumbnail links to the documented card and identifies its unverified finish", async t=>{
  const mount=require("./helpers/shopifyBuyingUiHarness.cjs");
  const {peer}=promoDetails(reviewedSets[0]);
  const reference=await createReferenceLookup()(peer,{signal:new AbortController().signal});
  const {card_id:id}=peer.card,{identity_sha256:identity}=peer.primary_image;
  for(const [candidate,valid] of [[reference,true],[{...reference,source_url:"https://scrydex.com/"},false],
    [{...reference,source_url:"https://other.invalid/mcd14-5"},false]]) {
    const ui=mount("../live/ReferenceArtwork.tsx",{id,identity,name:"Pikachu"},{
      "../../pokemonClient":{pokemonApi:async()=>({schema:"pokemon.private-reference-thumbnail.v1",
        card_id:id,identity_sha256:identity,reference:candidate})}});
    t.after(()=>ui.dispose());await new Promise(setImmediate);ui.update({});
    assert.equal(ui.find(e=>e.type==="img").length,valid?1:0);
    if (valid) {
      assert.equal(ui.find(e=>e.type==="a")[0].props.href,reference.source_url);
      assert.match(ui.html,/Scrydex reference/);assert.match(ui.html,/Card artwork © Pokémon/);
      assert.doesNotMatch(ui.html,/finish and edition unverified|does not verify/i);
    }
  }
});

test("ordinary references get one short label and only the first shared printing explains the finish check", () => {
  const { referenceCaption } = require("../src/lib/pokemon/catalogMedia.cjs");
  const card = { language: "en", set_code: "T16", collector_number: "006/012", variant: "normal", card_id: "en:T16:006/012:normal" };
  const reverse = { ...card, variant: "reverse", card_id: "en:T16:006/012:reverse" };
  const media = { basis: "catalog_source_reference", current_endpoint: true, image_sha256: H, source_ref: "example" };
  const details = [card, reverse].map(card => ({ card, media_evidence: media }));
  assert.deepEqual(referenceCaption(media, card), { label: "Reference art", message: null });
  assert.match(referenceCaption(media, card, details).message, /Normal \/ Reverse holo share this artwork/);
  assert.deepEqual(referenceCaption(media, reverse, details), { label: "Shared artwork", message: null });
  assert.equal(referenceCaption({ ...media, current_endpoint: false }, card, details), null);
});

test("visible copies share a reference per catalog identity and release it with their view",async()=>{
  const mount=require("./helpers/shopifyBuyingUiHarness.cjs"), calls=[], referenceReads=new Map();
  const attach=(identity=H)=>mount("../live/ReferenceArtwork.tsx",{id:targetId,identity,name:"Pikachu",referenceReads},{
    "../../pokemonClient":{pokemonApi:(op,body,signal)=>new Promise((resolve,reject)=>calls.push({resolve,reject,signal}))},
  });
  const first=attach(), second=attach(), other=attach("b".repeat(64));
  assert.equal(calls.length,2);
  first.dispose();
  assert.equal(calls[0].signal.aborted,false);
  const response={schema:"pokemon.private-reference-thumbnail.v1",card_id:targetId,identity_sha256:H,
    reference:{provider:"Pokémon TCG data",native_id:"example-1",thumbnail:"dGlsZQ=="}};
  calls[0].resolve(response);
  await new Promise(setImmediate);second.update({});
  assert.equal(second.find(e=>e.type==="img").length,1);
  const third=attach();await new Promise(setImmediate);third.update({});
  assert.equal(calls.length,2);assert.equal(third.find(e=>e.type==="img").length,1);
  other.dispose();assert(calls[1].signal.aborted);
  third.dispose();second.dispose();assert.equal(referenceReads.size,0);
  const fresh=attach();assert.equal(calls.length,3);
  calls[2].reject(Error("temporarily unavailable"));await new Promise(setImmediate);fresh.update({});
  const retry=fresh.find(e=>e.type==="button")[0];
  retry.props.onClick({preventDefault(){},stopPropagation(){}});fresh.update({});
  assert.equal(calls.length,4);fresh.dispose();assert(calls[3].signal.aborted);
});
