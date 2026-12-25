'use strict';
// The server refused a Shopify choice, checkout link or Buy&Ship details only for a listing naming another card or not
// available. A listing the hub sets aside for any other reason (a grade other than the one asked for, a title naming
// another printing) still got them, if a page asked. Now the hub's own assessment decides on the server too, on the
// fresh read; the page sends the grade it shops at, since its Grade filter is page state (2026-12-10).
const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {card,product}=require('./shopifyCatalogSamples.cjs');
const buying=require('../src/lib/pokemon/shopifyBuying.cjs');
const {createService,validateStored,RECORD_RETENTION_MS}=require('../src/lib/pokemon/shopifyBuyingServer.cjs');
const harness=require('./helpers/shopifyHookHarness.cjs');
const conversation='11111111-1111-4111-8111-111111111111',user={id:'owner-a'},owner=createHash('sha256').update(user.id).digest('hex');

function fixture(){
 let now=Date.now(),transform=v=>v,reads=0,quotes=0;
 const rows=new Map(),key=(o,k,id)=>[o,k,id].join('/');
 const store={async get(o,k,id){return structuredClone(rows.get(key(o,k,id))||null);},async put(o,k,id,v){if(k==='shopify_choices')validateStored(v,id);rows.set(key(o,k,id),structuredClone(v));},async delete(o,k,id){rows.delete(key(o,k,id));}};
 rows.set(key(owner,'chats',conversation),{id:conversation,version:1,expiresAt:now+RECORD_RETENTION_MS,pending:null,commercePending:null});
 function research(){const p=product();p.variants[0].checkout_url='https://synthetic-cards.example.org/cart/1:1';p.variants[0].eligible={native_checkout:true};p.variants[0].requires={selling_plan:false,components:false};return transform(normalizeCatalog({products:[p]},card,{now}));}
 const service=createService({authenticate:async ctx=>ctx?.id?{id:ctx.id}:null,store,now:()=>now,isEnabled:()=>true,
  getCard:async id=>({card:{...card,card_id:id}}),readOffer:async()=>{reads++;return research();},
  quoteBns:args=>{quotes++;return require('../src/lib/pokemon/shopifyBnsBridge.cjs').prepareBnsHandoff({...args,now});}});
 const invoke=(action,extra={})=>service.invoke(user,{action,conversation_id:conversation,...extra});
 async function select(extra={}){const current=await invoke('current'),o=research().offers[0];
  return invoke('select',{choice_id:current.choice?.choice_id||null,version:current.version,card_id:card.card_id,...Object.fromEntries(['product_id','variant_id','merchant_id'].map(k=>[k,o.shopify_catalog[k]])),expected_fingerprint:await buying.fingerprint(o),...extra});}
 const at=value=>({choice_id:value.choice.choice_id,version:value.version});
 return {service,invoke,select,at,research,record:()=>structuredClone(rows.get(key(owner,'shopify_choices',conversation))||null),
  transform:fn=>{transform=fn;},get reads(){return reads;},get quotes(){return quotes;}};
}
const refused=code=>error=>{assert.equal(error.code||error.message,code);return true;};
const otherMirror=research=>{research.offers[0].title=research.offers[0].title.replace('PSA 10','Master Ball Mirror PSA 10');return research;};

test('a PSA 10 listing gets no choice when the page shops at PSA 9, and the refused select leaves no choice or lock',async()=>{
 const f=fixture();
 await assert.rejects(f.select({requested_grade:'9'}),refused('shopify_choice_set_aside'));
 const record=f.record();assert.equal(record.choice_id,null);assert.equal(record.operation_id,null,'the reservation is released');
 for(const grade of ['10',''])assert.equal((await f.select({requested_grade:grade})).status,'selected');
});

test('a saved PSA 10 choice gets no checkout link or Buy&Ship details once the page shops at PSA 9',async()=>{
 const f=fixture(),chosen=await f.select({requested_grade:'10'});
 await assert.rejects(f.invoke('direct',{...f.at(chosen),requested_grade:'9'}),refused('shopify_choice_set_aside'));
 const after=await f.invoke('current');assert.equal(after.choice.choice_id,chosen.choice.choice_id,'the choice stays saved');assert.equal(f.record().operation_id,null);
 await assert.rejects(f.invoke('bns',{...f.at(after),destination:{country:'HK'},requested_grade:'9'}),refused('shopify_choice_set_aside'));
 assert.equal(f.quotes,0,'Buy&Ship is never asked');
 const ready=await f.invoke('direct',{...f.at(await f.invoke('current')),requested_grade:'10'});assert.equal(ready.status,'direct_ready');
 // A page from before this release sends no grade: the grade-free reasons still apply, the grade can't.
 assert.equal((await f.invoke('direct',f.at(ready))).status,'direct_ready');
 assert.equal((await f.invoke('bns',{...f.at(await f.invoke('current')),destination:{country:'HK'},requested_grade:'10'})).status,'bns_manual');
});

test('a fresh read naming another mirror pattern is refused with or without a grade; a recheck still shows it',async()=>{
 const f=fixture(),chosen=await f.select({requested_grade:'10'});
 f.transform(otherMirror);
 for(const extra of [{},{requested_grade:''},{requested_grade:'10'}])
  await assert.rejects(f.invoke('direct',{...f.at(await f.invoke('current')),...extra}),refused('shopify_choice_set_aside'));
 // A recheck only reads: the page shows why the listing is set aside.
 const read=await f.invoke('recheck',f.at(await f.invoke('current')));
 assert.equal(read.choice.choice_id,chosen.choice.choice_id);assert.match(read.offer.title,/Master Ball Mirror/);
 assert.ok(['selected','needs_confirmation'].includes(read.status));
 await assert.rejects(f.select({requested_grade:'10'}),refused('shopify_choice_set_aside'));
});

test('the grade goes only with buying actions, as a short string',async()=>{
 const f=fixture(),chosen=await f.select();
 for(const action of ['recheck','clear'])
  await assert.rejects(f.invoke(action,{...f.at(chosen),requested_grade:'10'}),refused('invalid_shopify_choice_request'));
 await assert.rejects(f.invoke('current',{requested_grade:'10'}),refused('invalid_shopify_choice_request'));
 for(const bad of [10,null,'x'.repeat(9),'1\n0'])
  await assert.rejects(f.invoke('direct',{...f.at(chosen),requested_grade:bad}),refused('invalid_shopify_choice_request'));
 // A grade the hub can't read sets nothing aside there ("needs checking"), so the server refuses nothing for it either.
 assert.equal((await f.invoke('direct',{...f.at(chosen),requested_grade:'PSA 11'})).status,'direct_ready');
});

test('the route answers a set-aside refusal as a 409 the page explains',async()=>{
 const source=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../src/app/api/creator-agent/pokemon-collector/shopify-choice/route.ts'),'utf8');
 const conflicts=source.match(/\[([^\]]*shopify_choice_identity_conflict[^\]]*)\]\.includes\(code\)\)return json\(409/);
 assert.ok(conflicts);assert.match(conflicts[1],/"shopify_choice_set_aside"/);
 const client=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../src/components/creator/pokemonClient.ts'),'utf8');
 assert.match(client,/shopify_choice_set_aside:"This listing doesn’t fit your search\. Pot won’t choose it/);
});

test('the actual hook sends the hub grade with select, checkout and Buy&Ship, and shows the refusal',async t=>{
 const f=fixture(),offers=f.research().offers,sent=[];
 const props={enabled:true,conversationId:conversation,cardId:card.card_id,offers,requestedGrade:'10',
  transport:async(_op,p)=>{sent.push(p);return f.service.invoke(user,p);}};
 const h=harness('shopper/useShopifyChoice.ts',{props});t.after(()=>h.dispose());await h.settle();
 await h.value.choose(offers[0]);await h.settle();assert.equal(h.value.result.status,'selected');
 await h.value.direct();await h.settle();assert.equal(h.value.result.status,'direct_ready');
 await h.value.bns({country:'HK'});await h.settle();assert.equal(h.value.result.status,'bns_manual');
 await h.value.recheck();await h.settle();
 assert.deepEqual(sent.map(p=>[p.action,p.requested_grade]),[['current',undefined],['select','10'],['direct','10'],['bns','10'],['recheck',undefined]]);
 // The store renames the listing between reads: the hub row still fits, the server's fresh read doesn't.
 // A refused action is followed by a read of the saved choice, for its version (2026-12-10): look past that read.
 const asked=()=>sent.filter(p=>p.action!=='current').at(-1);
 f.transform(otherMirror);await h.value.direct();await h.settle();
 assert.equal(asked().action,'direct');assert.equal(sent.at(-1).action,'current');assert.match(h.value.error,/doesn’t fit your search now\. Pot won’t choose it/);
 assert.equal(h.value.result.direct,undefined);
 // Buy&Ship too: a read that fits, then the store renames the listing before the shopper asks for Buy&Ship details.
 f.transform(v=>v);await h.value.restore();await h.settle();await h.value.recheck();await h.settle();assert.equal(h.value.error,'');
 f.transform(otherMirror);const before=f.quotes;await h.value.bns({country:'HK'});await h.settle();
 assert.deepEqual([asked().action,asked().requested_grade],['bns','10']);assert.equal(sent.at(-1).action,'current');assert.match(h.value.error,/doesn’t fit your search now/);
 assert.equal(f.quotes,before,'Buy&Ship is never asked');assert.equal(h.value.result.bns,undefined);
});

test('a listing its seller calls a proxy gets no choice, and a saved one no checkout link once its title says so (live 2026-12-25)',async()=>{
 const f=fixture(),proxy=research=>{research.offers[0].title+=' Proxy';return research;};
 const chosen=await f.select();f.transform(proxy);
 for(const [action,extra] of [['direct',{}],['bns',{destination:{country:'HK'}}]])await assert.rejects(f.invoke(action,{...f.at(await f.invoke('current')),...extra}),refused('shopify_choice_set_aside'));
 assert.equal(f.quotes,0);assert.equal((await f.invoke('current')).choice.choice_id,chosen.choice.choice_id);
 const g=fixture();g.transform(proxy);await assert.rejects(g.select(),refused('shopify_choice_set_aside'));assert.equal(g.record().choice_id,null);
});
