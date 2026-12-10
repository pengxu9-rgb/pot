'use strict';
// Partner-demo rehearsal fixes (23 Nov): a Japanese price question finds its card, Shopify buying options open in
// view, and catalog/variant codes read as words. Synthetic data only; no network.
const test=require('node:test'),assert=require('node:assert/strict');
const {catalogChatRequest}=require('../src/lib/pokemon/catalogChatRequest.cjs');
const {commerceIntent}=require('../src/lib/pokemon/commerceChat.cjs');
const {conversationText}=require('../src/lib/pokemon/conversationText.cjs');
const {variantLabel}=require('../src/lib/pokemon/variantLabel.cjs');
const {createConversationService}=require('../src/lib/pokemon/conversations.cjs');
const {createPrivateCollectorWorkspace,createMemoryStore}=require('../src/lib/pokemon/vendor/privateCollector.cjs');
const component=require('./helpers/shopifyBuyingUiHarness.cjs');

test('a Japanese or Chinese price phrase around one complete card becomes that card question',()=>{
 const cases={
  'ピカチュウ SV2a 173/165 いくら？':'ピカチュウ SV2A 173/165',
  'ピカチュウ SV2a 173/165の値段は？':'ピカチュウ SV2A 173/165',
  'リザードンex 201/165 SV2a の相場はいくらですか':'リザードンex SV2A 201/165',
  'リザードンex201/165SV2aいくら':'リザードンex SV2A 201/165',
  'Japanese リザードンex SV2a 201/165 価格':'Japanese リザードンex SV2A 201/165',
  '皮卡丘 SV2a 173/165 多少钱':'皮卡丘 SV2A 173/165',
 };
 for(const [text,question] of Object.entries(cases)){
  assert.deepEqual(catalogChatRequest(text),{question,segmented:false,price:true},text);
  assert.deepEqual(commerceIntent(text),{kind:'catalog_request'},text);
  const planned=conversationText(text,null);
  assert.deepEqual(planned.action,{type:'ask',question},text);
  assert.match(planned.notice,/Compare buying options to see seller asks/);assert.doesNotMatch(planned.notice,/\$|¥|\d+\.\d\d/,'states no price');
 }
 // Unchanged: no complete card, or English (which keeps its own research path).
 for(const text of ['ピカチュウ AR 151 いくら？','いくら','値段','Charizard ex SV2a 201/165 price'])assert.equal(catalogChatRequest(text),null,text);
 // A grade, marketplace, rarity or country word is never taken as the release, and a set code never folds into the name.
 for(const text of ['ピカチュウ SV2a 173/165 PSA10 いくら','ピカチュウ SV2a 173/165 SNKRDUNK 相場','リザードンex SV2a 201/165 SARの相場','リザードンex SV2a 201/165 ARいくら','Pikachu SV2a 173/165 JP いくら','Pikachu SV2a 173/165 PSA10','リザードンex SAR SV2a 201/165 いくら','ピカチュウ AR SV2a 173/165 いくら'])assert.equal(catalogChatRequest(text),null,text);
 assert.equal(commerceIntent('ピカチュウ SV2a 173/165 PSA10 いくら').kind,'research','a grade keeps the research path and its grade');
 // An instruction after the price phrase is removed first.
 assert.deepEqual(catalogChatRequest('ピカチュウ SV2a 173/165 いくら。不要下单或付款'),{question:'ピカチュウ SV2A 173/165',segmented:true,price:true});
 assert.match(conversationText('ピカチュウ SV2a 173/165 いくら？',null).notice,/certificate claims remain unverified/);
 assert.deepEqual(catalogChatRequest('Pikachu SV2a 173/165'),{question:'Pikachu SV2A 173/165',segmented:false},'no price flag without a price phrase');
});

function chats(result){
 const records=new Map(),store={async get(o,k,id){return structuredClone(records.get(o+'/'+k+'/'+id)||null);},async put(o,k,id,v){records.set(o+'/'+k+'/'+id,structuredClone(v));},async list(o,k){return [...records].filter(([key])=>key.startsWith(o+'/'+k+'/')).map(([,v])=>structuredClone(v));},async delete(o,k,id){records.delete(o+'/'+k+'/'+id);}};
 const REV='b'.repeat(64);
 const client={async advance({session,action,limit}){const turns=[...(session?.turns||[]),action];const r={catalog_revision:REV,turn_count:turns.length,goal_question:action.question,preferences:{},card_selection_blockers:{},selected_catalog_target:null,target_intent:null,...result};
  return {status:'accepted',session:{schema:'pokemon.pivota-collector-session.v1',turns,limit,expected_revision:REV},result:r,next_step:r.next_step};}};
 const authenticate=async c=>({id:c.id});
 return createConversationService({workspace:createPrivateCollectorWorkspace({client,store:createMemoryStore(),authenticate}),authenticate,store});
}

test('a price question without an exact card gets a clear ask for one, not the catalog feed wording',async()=>{
 const blocked={status:'evidence_or_scope_needed',candidate_cards:[],selection_blockers:['market_evidence_needed'],
  discovery:{task:'market_evidence_needed',status:'blocked'},next_step:{field:'collection_evidence',prompt:'Which exact printing should we track when an authorized feed is available?'}};
 const service=chats(blocked),ctx={id:'synthetic-demo-owner'};
 const empty=await service.create(ctx,{}),chat=await service.send(ctx,{id:empty.id,version:empty.version,text:'ピカチュウ AR 151 いくら？'});
 const reply=chat.messages.at(-1).text;
 // A Japanese question gets the prompt in Japanese (replyLanguage.cjs, 2026-11-26); the example card stays as written.
 assert.doesNotMatch(reply,/authorized feed/);assert.match(reply,/セット記号とカード番号|セット記号・カード番号/);assert.match(reply,/ピカチュウ SV2a 173\/165/);assert.match(reply,/最近の成約価格/);
 const en=await service.create(ctx,{}),enChat=await service.send(ctx,{id:en.id,version:en.version,text:'how much is Pikachu AR 151?'});
 assert.match(enChat.messages.at(-1).text,/set code and number/);assert.match(enChat.messages.at(-1).text,/where available, recent sold prices/);
 // Any other blocked result keeps the catalog's own prompt.
 const other=chats({...blocked,discovery:{task:'gameplay_evidence_needed',status:'blocked'},next_step:{field:'collection_evidence',prompt:'Which game format?'}});
 const e2=await other.create(ctx,{}),c2=await other.send(ctx,{id:e2.id,version:e2.version,text:'deck help'});
 assert.equal(c2.messages.at(-1).text,'Which game format?');
 // A buyback or where-to-buy question blocked the same way keeps the catalog's own prompt.
 for(const text of ['ピカチュウ 買取','where can I buy raw cards']){const s2=chats(blocked),e3=await s2.create(ctx,{}),c3=await s2.send(ctx,{id:e3.id,version:e3.version,text});
  assert.match(c3.messages.at(-1).text,/authorized feed/,text);}
});

test('catalog variant codes read as printings and unknown words stay as written',()=>{
 const cases={holo:'Holo',normal:'Non-holo',reverse:'Reverse holo',reverse_pokeball:'Poké Ball mirror',reverse_masterball:'Master Ball mirror',
  holo_1999_2000_copyright:'Holo 1999–2000 copyright',holo_shadowless_1st_edition:'Holo Shadowless 1st Edition',holo_unlimited:'Holo Unlimited',reverse_cosmos:'Reverse holo cosmos'};
 for(const [code,label] of Object.entries(cases))assert.equal(variantLabel(code),label,code);
 for(const bad of ['',null,undefined,7])assert.equal(variantLabel(bad),'Not reported');
 assert.equal(variantLabel('unverified_multi_record'),'Not yet confirmed');assert.equal(variantLabel('Holo_X'),'Holo X','an unexpected code is shown, not hidden');
});

test('choosing a Shopify listing brings its buying options to the top of the sheet and focuses the heading',()=>{
 const choice={choice_id:'22222222-2222-4222-8222-222222222222',card_id:'ja:SV2A:201/165:holo',merchant_id:'m',product_id:'p',variant_id:'v',expires_at:new Date(Date.now()+60000).toISOString()};
 const base={result:{schema:'pokemon.shopify-choice.v1',status:'needs_recheck',version:1,busy:false,choice},pending:'',error:'',hidden:false,clear(){},release(){},restore(){},recheck(){},confirm(){},direct(){},bns(){},guard(){return true;}};
 const ui=component('ShopifyBuyingPaths.tsx',{controller:base});
 const section=ui.find(n=>n.type==='section')[0],heading=ui.find(n=>n.type==='h3')[0];
 const calls=[];section.ref.current={scrollIntoView(o){calls.push(['scroll',o]);}};heading.ref.current={focus(o){calls.push(['focus',o]);}};
 ui.update({controller:{...base,pending:'current'}});assert.deepEqual(calls,[],'restoring a saved listing does not move the sheet');
 ui.update({controller:{...base,pending:'select'}});
 assert.equal(JSON.stringify(calls),JSON.stringify([['scroll',{block:'start',behavior:'smooth'}],['focus',{preventScroll:true}]]));
 ui.dispose?.();
});

test('Shopify photos and quotes show no internal source references',()=>{
 const fs=require('node:fs');
 const paths=fs.readFileSync(require.resolve('../src/components/creator/pokemon/shopper/ShopifyBuyingPaths.tsx'),'utf8');
 assert.doesNotMatch(paths,/photo\.evidence_ref|photo\.observed_at/);
 assert.doesNotMatch(paths,/Reported seller<\/dt><dd>[^<]*offer\.seller\?\.id/,'the shop ID stays under Listing references only');
 assert.match(paths,/<dt>Merchant<\/dt><dd>\{choice\.merchant_id\}/);
 const review=fs.readFileSync(require.resolve('../src/components/creator/pokemon/live/BnsReview.tsx'),'utf8');
 assert.match(review,/<details><summary>Quote reference<\/summary><small>\{quote\.buyship\.quote_id\}<\/small><\/details>/);
});

test('with PSA 10 asked for, a listing that states no grade folds below the PSA 10 claims (live 25 Nov: $2 raw cards read as PSA 10 prices)',t=>{
 const board=require('./helpers/comparisonBoardHarness.cjs');
 const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
 const now=Date.now(),raw=product({id:'2',shop:'2',amount:200});raw.title=raw.variants[0].title='Synthetic Japanese Charizard ex SV4a 349/190';
 const research=normalizeCatalog({products:[product({amount:20000}),raw]},card,{now});
 const asked=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>asked.dispose());
 const html=asked.html,fold=html.indexOf('Grade not stated · 1 listing');
 assert.ok(fold>0,'one folded group');assert.match(html,/These listings don’t state a grade and many are ungraded cards/);
 assert.ok(html.indexOf('$200.00')<fold,'the PSA 10 claim stays above');assert.ok(html.lastIndexOf('$2.00')>fold,'the no-grade listing sits inside the fold');
 assert.ok(!/<details[^>]*Listings with no grade stated[^>]*open/.test(html),'folded by default');
 const plain=board({offers:research.offers,research,cardId:card.card_id,clock:now});t.after(()=>plain.dispose());
 assert.doesNotMatch(plain.html,/Grade not stated ·/,'no fold without a requested grade');
 const onlyRaw=normalizeCatalog({products:[raw]},card,{now});
 const none=board({offers:onlyRaw.offers,research:onlyRaw,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>none.dispose());
 assert.match(none.html,/No PSA 10 claims in this view\./);assert.match(none.html,/Grade not stated · 1 listing/);
});

test('a grade claim Pot could not trust stays with the claims; only listings stating no grade fold, and a selected one opens the fold',t=>{
 const board=require('./helpers/comparisonBoardHarness.cjs');
 const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
 const now=Date.now(),raw=product({id:'2',shop:'2',amount:200}),vague=product({id:'3',shop:'3',amount:5000});
 raw.title=raw.variants[0].title='Synthetic Japanese Charizard ex SV4a 349/190';
 vague.title=vague.variants[0].title='Synthetic Japanese Charizard ex SV4a 349/190 PSA 10 or PSA 9';
 const research=normalizeCatalog({products:[raw,vague]},card,{now});
 const h=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 const fold=h.html.indexOf('Grade not stated · 1 listing');
 assert.ok(fold>0);assert.ok(h.html.indexOf('$50.00')<fold,'the untrusted claim is not folded');assert.ok(h.html.lastIndexOf('$2.00')>fold);
 const rawId=research.offers.find(o=>o.price_minor===200).offer_id;
 const picked=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10',selectedId:rawId});t.after(()=>picked.dispose());
 assert.match(picked.html,/<details[^>]*aria-label="Listings with no grade stated"[^>]*open=""/,'a selected listing inside the fold is shown');
 picked.update({selectedId:''});assert.match(picked.html,/<details[^>]*aria-label="Listings with no grade stated"[^>]*open=""/,'stays open when the selection moves out');
 const other={...card,card_id:'en:SV4A:349/190:holo'};picked.update({cardId:other.card_id});
 assert.doesNotMatch(picked.html,/<details[^>]*aria-label="Listings with no grade stated"[^>]*open=""/,'a different card starts folded');
});

test('grading words the parser does not read keep a listing with the claims; folded Shopify rows still count and are pointed to',t=>{
 const board=require('./helpers/comparisonBoardHarness.cjs');
 const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
 const now=Date.now(),titled=(id,amount,title)=>{const p=product({id,shop:id,amount});p.title=p.variants[0].title=title;return p;};
 const base='Synthetic Japanese Charizard ex SV4a 349/190';
 const research=normalizeCatalog({products:[titled('1',30000,base+' PSA GEM MT 10'),titled('2',31000,base+' SGC 10'),titled('3',32000,base+' PSA-10'),titled('4',200,base)]},card,{now});
 const h=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 const fold=h.html.indexOf('Grade not stated · 1 listing');
 assert.ok(fold>0,'only the listing with no grading words folds');
 for(const price of ['$300.00','$310.00','$320.00'])assert.ok(h.html.indexOf(price)>=0&&h.html.indexOf(price)<fold,price+' stays with the claims');
 assert.match(h.html,/Shopify stores <span>4 listings/,'the header counts folded rows');
 assert.match(h.html,/1 listing states no grade and is under Grade not stated below\./);
 const onlyRaw=normalizeCatalog({products:[titled('5',200,base)]},card,{now});
 const all=board({offers:onlyRaw.offers,research:onlyRaw,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>all.dispose());
 assert.match(all.html,/aria-label="Shopify stores listings"/,'the Shopify section stays when every row folds');
});

test('a title naming one mirror pattern leaves a card of another finish\'s comparison; identity evidence is unchanged',t=>{
 const board=require('./helpers/comparisonBoardHarness.cjs'),{titleNamesOtherMirror}=require('../src/lib/pokemon/comparisonQuality.cjs');
 const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
 const now=Date.now(),titled=(id,amount,title)=>{const p=product({id,shop:id,amount});p.title=p.variants[0].title=title;return p;};
 const base='Synthetic Japanese Charizard ex SV4a 349/190';
 const research=normalizeCatalog({products:[titled('1',30000,base+' PSA 10'),titled('2',250000,base+' Master Ball Mirror PSA 10')]},card,{now});
 // Step 4 (2026-12-10): the one title reader now reads the mirror words, so the Shopify reader itself names that listing
 // a different finish; the board still leaves it out of the comparison.
 const [plain,mirror]=research.offers;
 assert.equal(plain.identity_evidence.status,'candidate');
 assert.equal(mirror.identity_evidence.status,'conflict');assert.deepEqual(mirror.identity_evidence.conflicting_fields,['finish']);
 assert.equal(mirror.identity_evidence.claims.finish,'reverse_masterball');
 const h=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 const excluded=h.html.indexOf('Shopify stores · Excluded from comparison');
 assert.ok(excluded>0);assert.ok(h.html.indexOf('$2,500.00')>excluded,'the mirror listing is excluded');assert.match(h.html,/The listing title names a different printing of this card/);assert.ok(h.html.indexOf('$300.00')<excluded,'the PSA 10 claim for this card stays');
 // Live title (SNKRDUNK, 25 Nov) and the review's cases.
 for(const [title,finish,expected] of [
  ['Pikachu C: Master Ball Mirror[SV2a 025/165](Pokemon Card 151)','normal',true],['ピカチュウ マスボミラー','normal',true],['ピカチュウ モンボミラー','reverse_masterball',true],
  ['Poké Ball Mirror Pikachu 025/165','normal',true],['Poke-Ball mirror pikachu','normal',true],['皮卡丘 大师球 镜面','normal',true],
  ['Pikachu C: Master Ball Mirror[SV2a 025/165]','reverse_masterball',false],['Poke Ball [SV2a 165/165]','normal',false],['モンスターボール SV2a 165/165','normal',false],
  ['マスターボール ACE SPEC SV5K 069/071','normal',false],['Pokemon Card 151 Master Ball set Pikachu','normal',false],['Pikachu not master ball mirror','normal',false],
  ['Pikachu Master Ball Mirror ではない','normal',false],['Pikachu master ball mirror / poke ball mirror','normal',false],['Poke Ball Reverse Holo 164/165','reverse',false],['ピカチュウ ミラー','reverse_pokeball',false],
  ['Master Ball Foil ACE SPEC TEF 153/162','holo',false],['Poké Ball Foil','normal',false],['Not a Poké Ball or Master Ball mirror','normal',false],['Non-Master Ball mirror','normal',false],
  ['Master Ball Mirror (not Poké Ball Mirror) PSA 10','normal',true],['Master Ball Mirror (not Poké Ball Mirror) PSA 10','reverse_masterball',false],
  ['Not Master Ball Mirror; Poké Ball Mirror','reverse_masterball',true],['Not Master Ball Mirror; Poké Ball Mirror','reverse_pokeball',false],
  ['Master Ball Mirror (not Master Ball Mirror)','normal',false],['Not Master Ball Mirror or Poké Ball Mirror','normal',false],
  ['Poké Ball or Master Ball Mirror','normal',false],['Master Ball Mirror or Poké Ball','normal',false],
  ['Not Poké Ball Mirror but Master Ball Mirror','reverse_pokeball',true],['Not Poké Ball Mirror but Master Ball Mirror','reverse_masterball',false],
  ['Master Ball Mirror and not Poké Ball Mirror','normal',true],['Master Ball Mirror & not Poké Ball Mirror','normal',true],
  ['Master Ball Mirror and not Poké Ball Mirror','reverse_masterball',false],['Master Ball Mirror or not Poké Ball Mirror','normal',false],
  ['Not only Poké Ball Mirror but also Master Ball Mirror','normal',false],
  ['Pikachu Monster Ball Mirror 025/165','normal',true],['Pikachu Master Ball RH','normal',true],['피카츄 마스터볼 미러','normal',true]])
  assert.equal(titleNamesOtherMirror(title,finish),expected,title+' / '+finish);
});

test('an excluded listing that states no grade stays under Excluded with its reason, not in the grade fold',t=>{
 const board=require('./helpers/comparisonBoardHarness.cjs');
 const {card,product}=require('./shopifyCatalogSamples.cjs'),{normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
 const now=Date.now(),titled=(id,amount,title)=>{const p=product({id,shop:id,amount});p.title=p.variants[0].title=title;return p;};
 const base='Synthetic Japanese Charizard ex SV4a 349/190';
 const research=normalizeCatalog({products:[titled('1',30000,base+' PSA 10'),titled('2',400,base+' Monster Ball Mirror'),titled('3',200,base)]},card,{now});
 const h=board({offers:research.offers,research,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>h.dispose());
 const excluded=h.html.indexOf('Shopify stores · Excluded from comparison'),fold=h.html.indexOf('Grade not stated · 1 listing');
 assert.ok(excluded>0&&fold>0);assert.ok(h.html.indexOf('$4.00')>excluded&&h.html.indexOf('$4.00')<fold,'the mirror listing sits under Excluded');
 assert.ok(h.html.lastIndexOf('$2.00')>fold,'the plain no-grade listing folds');
 assert.match(h.html,/The listing title names a different printing of this card/,'the excluded listing keeps its reason');
 assert.doesNotMatch(h.html,/No PSA 10 claims in this view/,'a PSA 10 claim is on screen');
 // Only an excluded listing and a no-grade one: say plainly that no PSA 10 claim is left.
 const onlyOthers=normalizeCatalog({products:[titled('4',400,base+' Monster Ball Mirror'),titled('5',200,base)]},card,{now});
 const none=board({offers:onlyOthers.offers,research:onlyOthers,cardId:card.card_id,clock:now,requestedPsaGrade:'10'});t.after(()=>none.dispose());
 assert.match(none.html,/No PSA 10 claims in this view\./);
});
