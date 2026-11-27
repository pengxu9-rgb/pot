'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeCatalog}=require('../src/lib/pokemon/shopifyCatalog.cjs');
const {comparisonAssessment}=require('../src/lib/pokemon/comparisonQuality.cjs');
const {wordingCautions,likelyMatches}=require('../src/lib/pokemon/likelyMatch.cjs');
// Synthetic stores. Titles and prices mirror the shape of the 2026-11-12 production read for
// en:SV03.5:199/165 (18 listings, one at $15 among $235-$425); no real store name is used.
const card={card_id:'en:SV03.5:199/165:holo',name:'Charizard ex',language:'en',set_code:'SV03.5',collector_number:'199/165'};
function read(rows,{target=card,now=Date.now()}={}){
 const products=rows.map(([title,amount,currency='USD',available=true],i)=>({id:'gid://shopify/p/synthetic'+i,title,description:{plain:''},media:[],
  variants:[{id:'gid://shopify/ProductVariant/'+(i+1),title,url:`https://synthetic-store-${i}.example.org/products/card?variant=${i+1}`,price:{amount,currency},availability:{available},
   seller:{id:'gid://shopify/Shop/'+(i+1),name:'Synthetic store '+i,url:`https://synthetic-store-${i}.example.org`}}]}));
 const offers=normalizeCatalog({products},target,{now}).offers;
 const sectionOf=o=>comparisonAssessment(o,target.card_id,now,undefined,'').section;
 const view=extra=>likelyMatches(offers,{cardId:target.card_id,cardName:target.name,clock:now,sectionOf,...extra});
 return {offers,sectionOf,now,view,byTitle:t=>offers.find(o=>o.title===t),entry:(v,t)=>v.byId.get(offers.find(o=>o.title===t).offer_id)};
}
const live=[
 ['Charizard ex (199/165) [Scarlet & Violet 151]',23520],['Charizard ex - 199/165',32500],['Charizard ex – 199/165 NM',28700],['199/165 Charizard EX - Pokemon TCG',41900],
 ['Charizard ex Special Illustration Rare 199/165 Pokémon 151 - NM READ FIRST PIC',1500],
 ['Pokemon TCG 2023 Charizard EX Scarlet & Violet 151, 199/165, PSA 9 Mint',35000],
 ['Charizard ex - 006/165 - Double Rare',799],['Charizard ex - 199/165',1199,'CAD'],
];
test('title wording that means "not a normal copy of this card" is named',()=>{
 for(const [title,label] of [
  ['Charizard ex 199/165 PROXY custom card','not an original card'],['Charizard ex 199/165 pr0xy','not an original card'],['Charizard ex 199/165 handmade','not an original card'],
  ['Charizard ex 199/165 - NM READ FIRST PIC','seller points to the photos or description'],
  ['Charizard ex 199/165 creased, see description','damage mentioned'],['Charizard ex 199/165 scratched','damage mentioned'],['Charizard ex 199/165 small dent','damage mentioned'],
  ['Charizard ex 199/165 lot of 10 cards','more than one card or a choice of cards'],['Charizard ex 199/165 Set of 4','more than one card or a choice of cards'],
  ['Charizard ex 199/165 4 card lot','more than one card or a choice of cards'],['Charizard ex 199/165 ×4','more than one card or a choice of cards'],
  ['Choose your card: Charizard ex 199/165','more than one card or a choice of cards'],['empty PSA 10 slab label only Charizard ex 199/165','not the card itself'],
  ['リザードンex 199/165 オリカ','not an original card'],['リザードンex PSA10 ケースのみ 空スラブ','not the card itself'],['リザードンex 199/165 傷あり','damage mentioned'],
 ])assert.ok(wordingCautions(title,'Charizard ex').includes(label),title);
});
test('ordinary titles and card names that contain a warning word are not accused',()=>{
 for(const title of ['Charizard ex (199/165) [Scarlet & Violet 151]','Pokemon TCG 2023 Charizard EX Scarlet & Violet 151, 199/165, PSA 9 Mint','Charizard ex - 199/165 - NM','リザードンex SAR SV4a 349/190 PSA10',
  'Charizard ex 199/165 Holo Rare','Charizard ex 199/165 HP 330','Charizard ex 199/165 Lightly Played',
  // A collector number is not a multiplier.
  'Mega Charizard X 2/12'])assert.deepEqual(wordingCautions(title,'Charizard ex'),[],title);
 // Real card names: with or without the chosen card's name passed in.
 for(const [title,name] of [['Custom Catcher 171/214','Custom Catcher'],['Iron Bundle 056/182','Iron Bundle'],['Bent Spoon 052/064','Bent Spoon'],['ジャンクアーム 087/095','ジャンクアーム']]){
  assert.deepEqual(wordingCautions(title,name),[],title);assert.deepEqual(wordingCautions(title),[],title+' without a name');}
 // A card whose own name contains a warning word that nobody listed is protected by the name it was chosen under,
 // and a real warning beside that name is still caught.
 assert.deepEqual(wordingCautions('Jumbo Snorlax 143/165 NM','Jumbo Snorlax'),[]);
 assert.deepEqual(wordingCautions('Custom Catcher 171/214 PROXY','Custom Catcher'),['not an original card']);
 assert.deepEqual(wordingCautions('Iron Bundle 056/182 lot of 4','Iron Bundle'),['more than one card or a choice of cards']);
 assert.deepEqual(wordingCautions(undefined),[]);
 // No runaway matching on a very long title.
 const started=Date.now();wordingCautions(('Charizard ex 199/165 not a '.repeat(80)).slice(0,2000),'Charizard ex');wordingCautions('no creases'+' '.repeat(200000)+'x','Charizard ex');assert.ok(Date.now()-started<200);
});
test('the suspect $15 listing is cautioned and kept out of the ranking; the like-for-like listings are lined up by price',()=>{
 const r=read(live),view=r.view(),cheap=r.entry(view,live[4][0]);
 assert.deepEqual(cheap.cautions,['seller points to the photos or description']);assert.equal(cheap.rank,null);assert.equal(cheap.lowest,false);
 assert.equal(view.groups.length,1);const g=view.groups[0];
 assert.deepEqual({currency:g.currency,grade:g.grade,count:g.count,min:g.minimum_minor,max:g.maximum_minor,cautioned:g.cautioned},{currency:'USD',grade:'ungraded',count:4,min:23520,max:41900,cautioned:1});
 assert.deepEqual(g.offer_ids.map(id=>r.offers.find(o=>o.offer_id===id).price_minor),[23520,28700,32500,41900]);
 assert.equal(r.entry(view,live[0][0]).lowest,true);assert.equal(r.entry(view,live[0][0]).rank,1);assert.equal(r.entry(view,live[3][0]).rank,4);
 // The same $15 listing with an innocent title is caught by its price alone.
 const plain=read([...live.slice(0,4),['Charizard ex 199/165 Near Mint',1500]]),v2=plain.view(),low=plain.entry(v2,'Charizard ex 199/165 Near Mint');
 assert.deepEqual(low.cautions,['price far below the other listings']);assert.equal(low.rank,null);assert.equal(v2.groups[0].minimum_minor,23520);
});
test('cheap proxies do not make a suspect plain listing look normal',()=>{
 // Reviewer case: proxy $5, custom $6, a plain $15 row, then $300 and $310. The wording-cautioned rows are not a price reference.
 const r=read([['Charizard ex 199/165 proxy',500],['Charizard ex 199/165 custom card',600],['Charizard ex 199/165',1500],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',31000],['199/165 Charizard ex',30500]]),view=r.view();
 const plain=r.entry(view,'Charizard ex 199/165');assert.deepEqual(plain.cautions,['price far below the other listings']);assert.equal(plain.lowest,false);assert.equal(plain.rank,null);
 assert.equal(view.groups[0].count,3);assert.equal(view.groups[0].minimum_minor,30000);
});
test('a split sample makes no price claim, and fewer than three clean rows are never lined up',()=>{
 // Reviewer case: $100, $105, $600, $620. Half the sample is not "an outlier".
 const split=read([['Charizard ex 199/165',10000],['Charizard ex - 199/165',10500],['Charizard ex (199/165)',60000],['199/165 Charizard ex',62000]]),v=split.view();
 assert.deepEqual(v.groups,[]);assert.ok([...v.byId.values()].every(e=>e.cautions.length===0&&e.rank===null&&e.lowest===false));
 const two=read(live.slice(0,2));assert.deepEqual(two.view().groups,[]);
 // Three listings, two cautioned: one clean row, nothing to line up and no "lowest" badge.
 const spoiled=read([['Charizard ex 199/165',30000],['Charizard ex 199/165 proxy',29000],['Charizard ex 199/165 lot of 3',31000]]),v3=spoiled.view();
 assert.deepEqual(v3.groups,[]);assert.ok([...v3.byId.values()].every(e=>e.lowest===false));
 // Four rows with one low outlier leave three ranked rows; three rows with one low outlier leave two, which is not a line-up.
 const three=read([['Charizard ex 199/165',1000],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',31000]]);assert.deepEqual(three.view().groups,[]);
 // Another card, a missing section function and malformed input are all inert.
 const r=read(live);assert.deepEqual(likelyMatches(r.offers,{cardId:'ja:SV4A:349/190:holo',clock:r.now,sectionOf:r.sectionOf}).groups,[]);
 assert.deepEqual(likelyMatches(r.offers,{cardId:card.card_id}).groups,[]);assert.deepEqual(likelyMatches(null,{sectionOf(){}}).groups,[]);
 assert.deepEqual(likelyMatches([null,{},{offer_id:5}],{cardId:card.card_id,sectionOf:()=> 'review'}).groups,[]);
});
test('a likely-match group never mixes grades, currencies, other card numbers, unavailable listings or eBay rows',()=>{
 const r=read(live),view=r.view(),ranked=new Set(view.groups.flatMap(g=>g.offer_ids));
 const psa9=r.byTitle(live[5][0]),other=r.byTitle(live[6][0]),cad=r.offers.find(o=>o.currency==='CAD');
 for(const o of [psa9,other,cad]){assert.equal(ranked.has(o.offer_id),false,o.title);assert.equal(view.byId.get(o.offer_id).rank,null);}
 // The $7.99 listing is a different card number: excluded by the board, so neither ranked nor used as a price reference.
 assert.equal(r.sectionOf(other),'excluded');assert.equal(view.byId.get(other.offer_id).lowPrice,false);
 const sold=read([...live.slice(0,4),['Charizard ex - 199/165 sold',100,'USD',false]]),v2=sold.view();assert.equal(v2.groups[0].count,4);assert.equal(v2.groups[0].minimum_minor,23520);
 // An eBay row that would otherwise qualify is never lined up with store rows.
 const ebay={...r.offers[0],offer_id:'ebay:1',source:'ebay_us',native_id:'1',price_minor:30000};
 const mixed=likelyMatches([...r.offers,ebay],{cardId:card.card_id,cardName:card.name,clock:r.now,sectionOf:o=>o===ebay?'review':r.sectionOf(o)});
 assert.equal(mixed.byId.get('ebay:1')?.rank??null,null);assert.equal(mixed.groups.length,1);assert.equal(mixed.groups[0].count,4);assert.equal(mixed.groups[0].offer_ids.includes('ebay:1'),false);
 // Even beside three marketplace rows of the same class, where it would complete or join a group, eBay stays out.
 const market=r.offers.slice(0,3).map((o,i)=>({...o,offer_id:'mercari:'+i,source:'mercari',native_id:'m'+i,url:'https://jp.mercari.com/item/m'+i})),ebay2={...ebay,offer_id:'ebay:2',native_id:'2'};
 const both=likelyMatches([...market,ebay2],{cardId:card.card_id,cardName:card.name,clock:r.now,sectionOf:()=>'review'});
 assert.equal(both.groups.length,1);assert.equal(both.groups[0].count,3);assert.deepEqual([...both.groups[0].offer_ids].sort(),['mercari:0','mercari:1','mercari:2']);assert.equal(both.byId.get('ebay:2').rank,null);
});
test('ties share a rank and the lowest label, duplicates are counted once, and an even spread is not an outlier',()=>{
 const tie=read([['Charizard ex 199/165',30000],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',30000],['199/165 Charizard ex',35000]]),v=tie.view();
 const entries=tie.offers.map(o=>v.byId.get(o.offer_id));assert.deepEqual(entries.map(e=>e.rank),[1,1,1,4]);assert.deepEqual(entries.map(e=>e.lowest),[true,true,true,false]);
 // The same listing captured twice is one row on the board and one row here.
 // A second capture has its own offer id but the same source listing.
 const r=read(live.slice(0,4)),again={...r.offers[0],offer_id:'shopify:second-capture'},section=o=>o===again?'review':r.sectionOf(o);
 const {listingObservations}=require('../src/lib/pokemon/offerEvidence.cjs');assert.equal(listingObservations([...r.offers,again]).offers.length,4,'fixture is one listing captured twice');
 const twice=likelyMatches([...r.offers,again],{cardId:card.card_id,cardName:card.name,clock:r.now,sectionOf:section});
 assert.equal(twice.groups[0].count,4);assert.equal(new Set(twice.groups[0].offer_ids).size,4);
 const even=read([['Charizard ex 199/165',20000],['Charizard ex - 199/165',26000],['Charizard ex – 199/165',31000],['199/165 Charizard ex',90000]]),v2=even.view();
 assert.equal(v2.groups[0].count,4);assert.ok([...v2.byId.values()].every(e=>e.cautions.length===0));
 // Same input, same output and order.
 assert.deepEqual(JSON.stringify(read(live,{now:1e12}).view().groups),JSON.stringify(read(live,{now:1e12}).view().groups));
});
test('a two-grade or hedged grade title is not lined up as "no grade stated"',()=>{
 // Reviewer case: "PSA 10 / PSA 9" at $300 beside three plain titles became "Lowest of 4".
 const r=read([['Charizard ex 199/165 PSA 10 / PSA 9',30000],['Charizard ex 199/165',31000],['Charizard ex - 199/165',32000],['Charizard ex (199/165)',33000]]),v=r.view();
 assert.equal(r.byTitle('Charizard ex 199/165 PSA 10 / PSA 9').grade.review_required,true,'fixture is an ambiguous grade claim');
 assert.equal(r.entry(v,'Charizard ex 199/165 PSA 10 / PSA 9').rank,null);assert.equal(v.groups.length,1);assert.equal(v.groups[0].count,3);assert.equal(v.groups[0].minimum_minor,31000);
});
test('the low-price rule is strict at exactly 40% of the median, and a zero price is never ranked or a reference',()=>{
 // Median of the clean rows is 30000; 12000 is exactly 40% and is not flagged, 11999 is.
 const at=read([['Charizard ex 199/165',12000],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',30000],['199/165 Charizard ex',30000],['Charizard ex 199/165 NM',30000]]),v=at.view();
 assert.deepEqual(at.entry(v,'Charizard ex 199/165').cautions,[]);assert.equal(v.groups[0].count,5);assert.equal(v.groups[0].minimum_minor,12000);
 const under=read([['Charizard ex 199/165',11999],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',30000],['199/165 Charizard ex',30000],['Charizard ex 199/165 NM',30000]]),u=under.view();
 assert.deepEqual(under.entry(u,'Charizard ex 199/165').cautions,['price far below the other listings']);assert.equal(u.groups[0].count,4);
 const zero=read([['Charizard ex 199/165',0],['Charizard ex - 199/165',30000],['Charizard ex (199/165)',31000],['199/165 Charizard ex',32000]]),z=zero.view();
 assert.equal(zero.entry(z,'Charizard ex 199/165').rank,null);assert.equal(z.groups[0].count,3);assert.equal(z.groups[0].minimum_minor,30000);
});

test('a likely match leaves the ranking at its deadline and can rejoin after a fresh price check',t=>{
 const r=read(live.slice(0,4)),[first,...rest]=r.offers;
 const now=r.now,deadline=now+1000;
 const expiring={...first,fresh_until:new Date(deadline).toISOString(),price_minor:25000};
 const board=require('./helpers/comparisonBoardHarness.cjs');
 const h=board({offers:[expiring,...rest],cardId:card.card_id,clock:now});
 t.after(()=>h.dispose());
 assert.match(h.html,/Lowest of 4 likely matches/);
 assert.match(h.html,/Why this listing is only a likely match/);
 assert.doesNotMatch(h.html,/without a price rank|Why this price is not ranked/);
 h.update({clock:deadline});
 assert.match(h.html,/Lowest of 3 likely matches/);
 assert.match(h.html,/recheck price/);
 assert.equal(h.find(node=>node.type==='article').length,4);
 for(const unavailable of [expiring,{...expiring,fresh_until:null},{...expiring,observed_at:new Date(deadline+500).toISOString(),fresh_until:new Date(deadline+1000).toISOString()}]){
  const ranks=likelyMatches([unavailable,...rest],{cardId:card.card_id,clock:deadline,sectionOf:()=>'review'});
  assert.equal(ranks.byId.get(expiring.offer_id).rank,null);
  assert.deepEqual(ranks.groups[0].offer_ids,r.view().groups[0].offer_ids.filter(id=>id!==first.offer_id));
 }
 h.update({offers:[{...first,price_minor:45000,observed_at:new Date(deadline).toISOString()},...rest]});
 assert.match(h.html,/Lowest of 4 likely matches/);
 assert.match(h.html,/#4 of 4 likely matches by price/);
});
test('more ways of stating a problem are caught',()=>{
 for(const [title,label] of [['リザードンex 199/165 キズあり','damage mentioned'],['リザードンex 199/165 傷有り','damage mentioned'],['Charizard ex 199/165 small bend','damage mentioned'],['Charizard ex 199/165 torn corner','damage mentioned'],
  ['Charizard ex 199/165 small tear','damage mentioned'],['Charizard ex card lot','more than one card or a choice of cards'],['Charizard ex 199/165 3 copies','more than one card or a choice of cards'],
  ['Charizard ex 199/165 10 copies','more than one card or a choice of cards'],['Charizard ex 199/165 Fan Made','not an original card'],['Charizard ex 199/165 homemade','not an original card']])
  assert.ok(wordingCautions(title,'Charizard ex').includes(label),title);
 assert.deepEqual(wordingCautions('CGC 10 Charizard ex 199/165 Custom Label','Charizard ex'),[]);assert.deepEqual(wordingCautions('Torn World 090/100'),[]);
});
test('there is no "ruled out" exception: a warning word is never argued away by the words around it',()=>{
 // Three attempts at reading "no creases" / "scratch free" each let a real warning through. Every title below once came
 // back clean and ranked; all must keep a caution. The price is a spare note on a clean "not damaged" listing.
 for(const suffix of ['Proxy Free Shipping','Jumbo Free Shipping','Damaged Free Shipping','bent free shipping','fake free top loader','custom free gift',
  'Small Dent Free Tracked Shipping','Corner Crease Free UK Delivery','damage free with purchase','crease free royal mail','scratch free tracking','dent free penny sleeve','tear free pack',
  'no creases, bent corner','no creases, damaged','no creases and scratched back','no creases and dent on back','no bends and tears on corner','NM, no creases, custom','no damage, replica',
  'no creases or scratches, proxy','not the jumbo, creased','not without creases',
  // The spare cautions this costs.
  'Not damaged','no creases','no bends or creases','scratch free','damage-free','not a proxy, real card','(not the jumbo)'])
  assert.notDeepEqual(wordingCautions('Charizard ex 199/165 '+suffix,'Charizard ex'),[],suffix);
 for(const title of ['リザードンex 199/165 傷なし 折れあり','リザードンex 199/165 折れなし','リザードンex 傷なしではありません'])assert.notDeepEqual(wordingCautions(title,'リザードンex'),[],title);
 // End to end: neither row is ranked, and neither is "lowest".
 const r=read([['Charizard ex 199/165 Proxy Free Shipping',25000],['Charizard ex 199/165 Small Dent Free Tracked Shipping',26000],['Charizard ex 199/165',31000],['Charizard ex - 199/165',32000],['Charizard ex (199/165)',33000]]),v=r.view();
 for(const t of ['Charizard ex 199/165 Proxy Free Shipping','Charizard ex 199/165 Small Dent Free Tracked Shipping']){assert.equal(r.entry(v,t).rank,null,t);assert.equal(r.entry(v,t).lowest,false,t);}
 assert.equal(v.groups[0].count,3);assert.equal(v.groups[0].minimum_minor,31000);
});
test('a graded line-up needs a structured grade; a grade read from a title never forms one',()=>{
 // The crawler gives "PSA10", "PSA10 提出用" and "PSA 10 candidate" the same grade object (slab, seller_title_claim,
 // source_review_required). A title cannot tell a slab from a hope, so title-claimed slabs are not lined up at all.
 const r=read(live.slice(0,4)),asMarket=(o,i,grade)=>({...o,offer_id:'mercari:'+i,source:'mercari',native_id:'m'+i,url:'https://jp.mercari.com/item/m'+i,grade});
 const view=rows=>likelyMatches(rows,{cardId:card.card_id,cardName:card.name,clock:r.now,sectionOf:()=>'review'});
 const titleSlab={kind:'slab',company:'PSA',value:'10',certificate_verified:false,evidence:'seller_title_claim',review_required:true,review_reasons:['source_review_required'],special_label:null};
 const v1=view(r.offers.map((o,i)=>asMarket(o,i,titleSlab)));assert.deepEqual(v1.groups,[]);assert.ok([...v1.byId.values()].every(e=>e.rank===null&&e.lowest===false));
 // The same on Shopify, where every grade is a title claim: four "PSA 10" titles, one of them a hope, form no line-up.
 const shop=read([['Charizard ex 199/165 PSA 10',50000],['Charizard ex - 199/165 PSA 10',52000],['Charizard ex (199/165) PSA 10',51000],['Charizard ex 199/165 PSA 10 worthy',9000]]);
 assert.equal(shop.byTitle('Charizard ex 199/165 PSA 10 worthy').grade.kind,'slab','fixture: the normalizer reads this hope as a slab');assert.deepEqual(shop.view().groups,[]);
 // A structured grade field does form one, and a special label stays its own class.
 const structured=label=>({kind:'slab',company:'BGS',value:'10',certificate_verified:false,evidence:'snkr_used_condition',review_required:false,review_reasons:[],special_label:label});
 const rows=[...r.offers.slice(0,3).map((o,i)=>asMarket(o,i,structured(null))),asMarket({...r.offers[3],price_minor:900000},9,structured('black label'))],v2=view(rows);
 assert.equal(v2.groups.length,1);assert.equal(v2.groups[0].count,3);assert.match(v2.groups[0].gradeLabel,/^BGS 10/);assert.equal(v2.byId.get('mercari:9').rank,null);
 // Ungraded marketplace rows carry the backend's routine review flag and are still lined up; an unclear claim is not.
 const ungraded={kind:'unknown',company:null,value:null,certificate_verified:false,evidence:'no_grade_claim',review_required:true,review_reasons:['grade_not_reported','source_review_required'],special_label:null};
 const v3=view(r.offers.map((o,i)=>asMarket(o,i,ungraded)));assert.equal(v3.groups.length,1);assert.equal(v3.groups[0].count,4);assert.equal(v3.groups[0].gradeLabel,'No grade stated');
 // Each unclear marker on its own removes the row: the evidence value, and each of the three review reasons.
 for(const grade of [{...ungraded,evidence:'ambiguous_seller_title_claim',review_reasons:[]},{...ungraded,review_reasons:['ambiguous_grade_claim']},{...ungraded,review_reasons:['grade_claim_qualified']},{...ungraded,review_reasons:['conflicting_grade_claims']}]){
  const v=view([...r.offers.slice(0,3).map((o,i)=>asMarket(o,i,ungraded)),asMarket(r.offers[3],9,grade)]);assert.equal(v.byId.get('mercari:9').rank,null,JSON.stringify(grade));assert.equal(v.groups[0].count,3);}
 // The same for a structured slab that also carries a conflicting claim, beside three clean rows of its own class.
 const conflicted=view([...r.offers.slice(0,3).map((o,i)=>asMarket(o,i,structured(null))),asMarket(r.offers[3],9,{...structured(null),review_required:true,review_reasons:['conflicting_grade_claims']})]);
 assert.equal(conflicted.byId.get('mercari:9').rank,null);assert.equal(conflicted.groups[0].count,3);
 // Both structured evidence kinds count: a structured seller claim forms a line-up as the SNKRDUNK condition field does.
 const claim=view(r.offers.map((o,i)=>asMarket(o,i,{...structured(null),company:'PSA',evidence:'structured_seller_claim'})));assert.equal(claim.groups.length,1);assert.equal(claim.groups[0].count,4);assert.match(claim.groups[0].gradeLabel,/^PSA 10/);
});
test('the warning vocabulary covers the realistic words the fifth review found missing, without accusing ordinary titles',()=>{
 const c='Charizard ex 199/165 ';
 for(const [label,words] of [
  ['not an original card',['hand-made','fan-made','home-made','customized','customised','reproduction','reprinted','re-print','fakes','bootleg','knockoff','not authentic','altered art','hand painted','偽物','コピー品']],
  ['damage mentioned',['ripped','creasing','whitening','water stain','stained','scuffed','trimmed','miscut','folded','wrinkled','ink mark','damged','ダメージあり','破れあり','汚れあり','訳あり','白かけあり','スレあり','へこみあり','キズ','傷なし']],
  ['more than one card or a choice of cards',['lot','LOT','x10','10x','4 cards','bundles','bundled','play set','4枚','mystery']],
  ['not the card itself',['oversize','over-sized','ジャンボ','デジタル','コードカード','no card included','empty PSA 10 slab']],
  ['seller points to the photos or description',['as-is','read below','see condition','READ!!','現状品']]])
  for(const word of words)assert.ok(wordingCautions(c+word,'Charizard ex').includes(label),word);
 for(const suffix of ['','NM','Near Mint','Holo Rare','SIR','Special Illustration Rare','Scarlet & Violet 151','English','Japanese','Lightly Played','HP 330','(199/165)','Pokemon TCG 2023','Mint','1st Edition','Reverse Holo','sv2a','Full Art','Tag Team GX','Lost Thunder','Paradox Rift','Slot 3'])
  assert.deepEqual(wordingCautions(c+suffix,'Charizard ex'),[],JSON.stringify(suffix));
 // The card-name strip takes the first whole-name match only.
 assert.deepEqual(wordingCautions('Charizard ex proxy','prox'),['not an original card'],'a partial name erases nothing');
 assert.deepEqual(wordingCautions('Charizard ex proxy','roxy'),['not an original card'],'nor does a name that is the tail of a warning word');
 assert.deepEqual(wordingCautions('Jumbo 1/10 jumbo','Jumbo'),['not the card itself'],'a warning word equal to the whole name is caught on its second use');
 assert.deepEqual(wordingCautions('Jumbo Snorlax 143/165 jumbo card','Jumbo Snorlax'),['not the card itself'],'the same word again is still a warning');
 assert.deepEqual(wordingCautions('Mega Charizard X 2/12','Mega Charizard X'),[]);
 // Nothing here is slow on a very long title, including a long digit run before 枚.
 const started=Date.now();wordingCautions('1'.repeat(200000)+'枚','x');wordingCautions('x '.repeat(100000),'x');wordingCautions(' '.repeat(200000)+'lot','x');assert.ok(Date.now()-started<500);
});
test('a slab the parser does not recognise is not lined up with ungraded copies; raw rows form their own line-up',()=>{
 // Fifth-review cases: "PSA-6" at $200 became the "lowest" ungraded copy, and four unrecognised slabs made the raw copies look like outliers.
 const plain=[['Charizard ex 199/165',30000],['Charizard ex - 199/165',31000],['Charizard ex (199/165)',32000]];
 for(const title of ['Charizard ex 199/165 PSA-6','Charizard ex 199/165 PSA GEM MT 10','Charizard ex 199/165 Gem Mint 10','Charizard ex 199/165 graded 10','Charizard ex 199/165 slabbed','Charizard ex 199/165 SGC 10',
  'Charizard ex 199/165 TAG 10','Charizard ex 199/165 ACE 10','Charizard ex 199/165 Beckett 9.5','Charizard ex 199/165 P.S.A. 10','Charizard ex 199/165 CGC Pristine 10','Charizard ex 199/165 鑑定品','Charizard ex 199/165 PSA鑑定']){
  const r=read([[title,20000],...plain]),v=r.view();assert.equal(r.entry(v,title).rank,null,title);assert.equal(v.groups[0].count,3,title);assert.equal(v.groups[0].minimum_minor,30000,title);}
 const slabs=read([['Charizard ex 199/165 PSA GEM MT 10',85000],['Charizard ex - 199/165 PSA-10',90000],['Charizard ex (199/165) Gem Mint 10',95000],['199/165 Charizard ex slabbed',88000],['Charizard ex 199/165',30000],['Charizard ex 199/165 NM',31000]]),v=slabs.view();
 assert.deepEqual(v.groups,[],'two raw copies are not a line-up, and no slab-only group is formed');assert.ok([...v.byId.values()].every(e=>e.cautions.length===0),'the raw copies are not called outliers');
 // Words that merely look similar do not remove a row: "ungraded", 未鑑定, a TAG TEAM card name, "Ace Trainer".
 for(const title of ['Charizard ex 199/165 ungraded','Charizard ex 199/165 未鑑定','Charizard ex 199/165 Tag Team GX','Charizard ex 199/165 Ace Trainer']){const r=read([[title,30500],...plain]),v2=r.view();assert.equal(v2.groups[0].count,4,title);}
 // Structured raw rows line up in their own "Raw" class, apart from rows with no grade stated.
 const r=read(live.slice(0,4)),raw=(o,i,condition)=>({...o,offer_id:'snkr:'+i,source:'snkrdunk',native_id:'s'+i,url:'https://snkrdunk.com/apparels/1/used/'+i,seller_condition:condition,
  grade:{kind:'raw',company:null,value:null,certificate_verified:false,evidence:'structured_raw_claim',review_required:false,review_reasons:[],special_label:null}});
 const mixed=likelyMatches([...r.offers.slice(0,3).map((o,i)=>raw(o,i,'A')),raw(r.offers[3],9,'B')],{cardId:card.card_id,cardName:card.name,clock:r.now,sectionOf:()=>'review'});
 assert.equal(mixed.groups.length,1);assert.equal(mixed.groups[0].count,3);assert.match(mixed.groups[0].gradeLabel,/^Raw · a$/);assert.equal(mixed.byId.get('snkr:9').rank,null,'another condition is another class');
});
test('a card whose own name is a warning word still gets a line-up',()=>{
 // Reviewer case: every "Custom Catcher" listing was accused and none ranked.
 const target={card_id:'en:SM8:171/214:normal',name:'Custom Catcher',language:'en',set_code:'SM8',collector_number:'171/214'};
 const r=read([['Custom Catcher 171/214',300],['Custom Catcher - 171/214 NM',350],['Custom Catcher (171/214)',400],['Custom Catcher 171/214 Lost Thunder',320]],{target}),v=r.view();
 assert.ok([...v.byId.values()].every(e=>e.cautions.length===0));assert.equal(v.groups.length,1);assert.equal(v.groups[0].count,4);
});
