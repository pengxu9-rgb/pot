"use strict";
// View-time help for listings that cannot be an exact comparison.
//
// Two things happen here, both computed from rows already on screen and never
// written back into an offer:
//
// 1. Cautions. A title can name the right card and number and still not be a
//    normal copy of it (a proxy, a damaged copy, a lot, an empty slab). A price
//    far below the other listings of the same card is the same warning sign.
// 2. Likely-match groups. Store titles rarely state language, finish or
//    edition, so the exact comparison never activates. Listings whose title
//    matches the card's collector number with no conflict, in one currency and
//    one grade class, are still worth lining up by price as long as the board
//    says they are unverified.
const {offerEvidence,listingObservations}=require("./offerEvidence.cjs");
const {isEbay}=require("./purchaseLink.cjs");

const WORDING=[
  ["not an original card",/\b(?:pr[o0]x(?:y|ies)|custom(?:i[sz]ed)?(?:\s+made)?|hand[\s-]?(?:made|painted)|home[\s-]?made|fan[\s-]?made|replicas?|reproductions?|re-?print(?:s|ed)?|fan\s?art|altered(?:\s+art)?|orica|fakes?|counterfeits?|bootlegs?|knock[\s-]?offs?|not\s+authentic|unofficial|novelty|metal\s+(?:gold\s+)?card|gold\s+metal)\b|オリカ|プロキシ|自作|レプリカ|非公式|偽物|コピー/iu],
  ["seller points to the photos or description",/\b(?:read|see|check)\s+(?:the\s+)?(?:first\s+|1st\s+)?(?:pics?|pictures?|photos?|images?|desc(?:ription)?|below|condition)\b|\bread\s*!|\bas[\s-](?:is|pictured|shown)\b|画像参照|説明文?必読|写真(?:を)?(?:ご)?確認|現状品/iu],
  ["damage mentioned",/\b(?:damaged?|damged|creased?|creases|creasing|bent|bends?|torn|tears?|rips?|ripped|dent(?:s|ed)?|scratch(?:es|ed)?|scuff(?:s|ed)?|stain(?:s|ed)?|whitening|wrinkle[sd]?|folded|trimmed|miscut|ink\s+marks?|water\s?damage|heavily\s+played|heavy\s+play|poor\s+condition|dmg)\b|傷|キズ|折れ|凹み|へこみ|ダメージ|破れ|汚れ|スレ|白かけ|ジャンク|難あり|訳あり/iu],
  ["more than one card or a choice of cards",/\b(?:lots?|set\s+of\s+[2-9]\d*|(?:[2-9]|[1-9]\d+)\s+(?:cards|copies)|bundle[sd]?|bulk|play\s?set|mystery|choose\s+your|pick\s+your|you\s+pick|x\s?(?:[2-9]|[1-9]\d+)(?!\s*\/)|(?:[2-9]|[1-9]\d+)\s?x)\b|[×✕]\s?[2-9]|まとめ売り|セット売り|(?<!\d)(?:[2-9]|[1-9]\d{1,2})枚/iu],
  ["not the card itself",/\b(?:empty\s+(?:[\p{L}\p{N}]+\s+){0,3}(?:slab|case)|(?:label|case|slab)\s+only|display\s+case|no\s+card\s+included|code\s+card|digital|jumbo|over[\s-]?sized?|sticker|art\s+print|poster)\b|ケースのみ|空スラブ|ラベルのみ|ジャンボ|デジタル|コードカード/iu],
];
// There is deliberately no "the seller ruled it out" exception. Three attempts
// at reading phrases like "no creases" or "scratch free" each let a real warning
// through ("Proxy Free Shipping", "Small Dent Free Tracked Shipping",
// "no creases, bent corner"). A clean listing that says "not damaged" therefore
// carries a spare "damage mentioned" note; a warning is never argued away.
// Real card names that contain a warning word. The chosen card's own name is
// removed as well, so a card that is not listed here is still not accused of
// being a proxy, a lot or damaged by its own name.
const NAME_COLLISIONS=/\b(?:custom\s+catcher|iron\s+bundle|bent\s+spoon|torn\s+world|digital\s+(?:rain|hazard)|custom\s+label)\b|ジャンクアーム/giu;
const text=v=>typeof v==="string"?v.normalize("NFKC"):"";
const escape=v=>v.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
function wordingCautions(title,cardName){
  let t=text(title).replace(NAME_COLLISIONS," ");
  const name=text(cardName).trim();
  // The first whole-name match only: a short or partial name must not erase part of a warning word, and a
  // warning word that happens to equal the name is still caught when it appears a second time.
  if(name.length>=3&&name.length<=200)t=t.replace(new RegExp("(?<![\\p{L}\\p{N}])"+escape(name).replace(/\s+/g,"\\s+")+"(?![\\p{L}\\p{N}])","iu")," ");
  return WORDING.filter(([,pattern])=>pattern.test(t)).map(([label])=>label);
}

// At least this many rows are needed to line anything up, and a low price is
// only called out when it is the odd one out: at most a third of the sample.
const MIN_GROUP=3,LOW_RATIO=0.4,MAX_LOW_SHARE=1/3;
const median=values=>{const s=[...values].sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
function gradeClass(e){
  if(e.gradeKind==="slab")return e.gradeCompany&&e.gradeValue?`slab:${e.gradeCompany}:${e.gradeValue}${e.specialLabel?":"+String(e.specialLabel).toLowerCase():""}`:null;
  return e.gradeKind==="raw"?`raw:${String(e.sellerCondition||"condition unknown").toLowerCase()}`:"ungraded";
}
function gradeLabel(key){
  if(key==="ungraded")return "No grade stated";
  const parts=key.split(":");
  return parts[0]==="raw"?`Raw · ${parts.slice(1).join(":")}`:`${parts[1]} ${parts[2]}${parts[3]?" · "+parts[3]:""} · seller claim`;
}
const AMBIGUOUS_GRADE=new Set(["ambiguous_grade_claim","conflicting_grade_claims","grade_claim_qualified"]);
const GRADING_WORDS=/\b(?:graded|slab(?:bed|s)?|gem\s*m(?:in)?t|pristine|psa|p\.s\.a|bgs|cgc|beckett|(?:sgc|tag|ace|ags|ars)\s*-?\s*\d)|(?<!未)鑑定|スラブ/iu;
const STRUCTURED_GRADE=new Set(["snkr_used_condition","structured_seller_claim"]);
const channel=source=>source==="shopify"?"shopify":"marketplace";

// sectionOf(offer) is the board's own section for the row. Only rows the board
// already keeps as "needs checking" are lined up: excluded, sold and exact
// comparable rows keep their existing treatment. eBay rows are never lined up
// with other sources; the board isolates them for their access terms.
function likelyMatches(offers,{cardId,cardName,clock=Date.now(),sectionOf}={}){
  const byId=new Map(),groups=new Map();
  if(!Array.isArray(offers)||typeof sectionOf!=="function")return {byId,groups:[]};
  let rows;
  // The board shows one row per listing; duplicate captures of a listing must not be counted twice.
  try{rows=listingObservations(offers).offers;}catch{rows=offers;}
  for(const offer of rows){
    if(!offer||typeof offer.offer_id!=="string"||byId.has(offer.offer_id))continue;
    byId.set(offer.offer_id,{cautions:wordingCautions(offer.title,cardName),lowPrice:false,group:null,rank:null,lowest:false});
    if(offer.card_id!==cardId||isEbay(offer.source)||sectionOf(offer)!=="review")continue;
    const e=offerEvidence(offer,clock),identity=offer.identity_evidence;
    const numberMatched=Array.isArray(identity?.matched_fields)&&identity.matched_fields.includes("collector_number")&&
      (!Array.isArray(identity.conflicting_fields)||identity.conflicting_fields.length===0);
    // Grade classes:
    //  - A graded (slab) row is lined up only when its grade comes from a structured listing field. A grade read
    //    from a title cannot be told apart from a hope ("PSA 10 candidate", "PSA10 提出用", "PSA 9-10"), and a raw
    //    card ranked as the cheapest PSA 10 is the costliest mistake this view could make.
    //  - A row with an unclear or conflicting grade claim has no class at all.
    const g=offer.grade||{},unclear=g.evidence==="ambiguous_seller_title_claim"||Array.isArray(g.review_reasons)&&g.review_reasons.some(r=>AMBIGUOUS_GRADE.has(r));
    //  - A row that is not read as graded but whose title uses grading words ("PSA-6", "Gem Mint 10", "slabbed",
    //    鑑定品) is probably a slab the parser did not recognise. It is not lined up with ungraded copies.
    const titleSlab=e.gradeKind==="slab"&&!STRUCTURED_GRADE.has(g.evidence);
    const unparsedSlab=e.gradeKind!=="slab"&&GRADING_WORDS.test(text(offer.title));
    const grade=unclear||titleSlab||unparsedSlab?null:gradeClass(e);
    if(!numberMatched||!grade||!e.hasPrice||!(offer.price_minor>0)||e.availability!=="available"||e.freshness!=="current"||typeof offer.currency!=="string")continue;
    const key=`${channel(offer.source)}|${offer.currency}|${grade}`;
    if(!groups.has(key))groups.set(key,{key,currency:offer.currency,grade,gradeLabel:gradeLabel(grade),offers:[]});
    groups.get(key).offers.push(offer);
  }
  const result=[];
  for(const group of groups.values()){
    // Rows already cautioned for their wording say nothing about a normal price, so they are not a reference.
    const clean=group.offers.filter(o=>byId.get(o.offer_id).cautions.length===0);
    if(clean.length<MIN_GROUP)continue;
    const mid=median(clean.map(o=>o.price_minor)),low=clean.filter(o=>o.price_minor<mid*LOW_RATIO);
    // A split sample (several low, several high) is not one outlier: make no price claim about it.
    const flagged=low.length>0&&low.length<=Math.floor(clean.length*MAX_LOW_SHARE)?new Set(low):new Set();
    if(low.length>0&&flagged.size===0)continue;
    for(const offer of flagged){const entry=byId.get(offer.offer_id);entry.lowPrice=true;entry.cautions=[...entry.cautions,"price far below the other listings"];}
    const ranked=clean.filter(o=>!flagged.has(o)).sort((a,b)=>a.price_minor-b.price_minor||a.offer_id.localeCompare(b.offer_id));
    if(ranked.length<MIN_GROUP)continue;
    // Equal prices share a rank, and every row at the lowest price is "lowest".
    ranked.forEach((offer,index)=>{
      const rank=index>0&&ranked[index-1].price_minor===offer.price_minor?byId.get(ranked[index-1].offer_id).rank:index+1;
      Object.assign(byId.get(offer.offer_id),{group:group.key,rank,lowest:offer.price_minor===ranked[0].price_minor});
    });
    result.push({key:group.key,currency:group.currency,grade:group.grade,gradeLabel:group.gradeLabel,count:ranked.length,
      minimum_minor:ranked[0].price_minor,maximum_minor:ranked.at(-1).price_minor,median_minor:Math.round(median(ranked.map(o=>o.price_minor))),
      cautioned:group.offers.length-ranked.length,offer_ids:ranked.map(o=>o.offer_id)});
  }
  result.sort((a,b)=>b.count-a.count||a.key.localeCompare(b.key));
  return {byId,groups:result};
}
module.exports={wordingCautions,likelyMatches,MIN_GROUP,LOW_RATIO,MAX_LOW_SHARE,GRADING_WORDS};
