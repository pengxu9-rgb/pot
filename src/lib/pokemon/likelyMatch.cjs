"use strict";
// View-time help for listings that cannot be an exact comparison.
//
// Two things happen here, both computed from rows already on screen and never
// written back into an offer:
//
// 1. Cautions. A title can name the right card and number and still not be a
//    normal copy of it (a proxy, a damaged copy, a lot, an empty slab). A price
//    far below every other listing of the same card is the same warning sign.
// 2. Likely-match groups. Store titles rarely state language, finish or
//    edition, so the exact comparison never activates. Listings whose title
//    matches the card's collector number with no conflict, in one currency and
//    one grade class, are still worth lining up by price as long as the board
//    says they are unverified.
const {offerEvidence}=require("./offerEvidence.cjs");

const WORDING=[
  ["not an original card",/\b(?:prox(?:y|ies)|custom(?:\s+made)?|replicas?|reprints?|fan\s?art|orica|fake|counterfeit|unofficial|novelty|metal\s+(?:gold\s+)?card|gold\s+metal)\b|オリカ|プロキシ|自作|レプリカ|非公式/iu],
  ["seller points to the photos or description",/\b(?:read|see|check)\s+(?:the\s+)?(?:first\s+|1st\s+)?(?:pics?|pictures?|photos?|images?|desc(?:ription)?)\b|\bas\s+(?:is|pictured|shown)\b|画像参照|説明文?必読|写真(?:を)?(?:ご)?確認/iu],
  ["damage mentioned",/\b(?:damaged?|creased?|creases|bent|water\s?damage|heavily\s+played|heavy\s+play|poor\s+condition|dmg)\b|傷あり|折れ|ジャンク|難あり/iu],
  ["more than one card or a choice of cards",/\b(?:lot\s+of|bundle|bulk|playset|choose\s+your|pick\s+your|you\s+pick|x\s?[2-9]\d*|[2-9]\d*\s?x)\b|まとめ売り|セット売り|\d+枚セット/iu],
  ["not the card itself",/\b(?:empty\s+(?:slab|case)|(?:label|case|slab)\s+only|display\s+case|code\s+card|digital|jumbo|oversized|sticker|art\s+print|poster)\b|ケースのみ|空スラブ|ラベルのみ/iu],
];
const text=v=>typeof v==="string"?v.normalize("NFKC"):"";
function wordingCautions(title){
  const t=text(title);
  return WORDING.filter(([,pattern])=>pattern.test(t)).map(([label])=>label);
}

// Half of the sample must sit well above a price before it is called an outlier.
const MIN_GROUP=3,LOW_RATIO=0.4;
const median=values=>{const s=[...values].sort((a,b)=>a-b),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
function gradeClass(e){
  if(e.gradeKind==="slab")return e.gradeCompany&&e.gradeValue?`slab:${e.gradeCompany}:${e.gradeValue}`:null;
  return e.gradeKind==="raw"?"raw":"ungraded";
}
const gradeLabel=key=>key==="raw"?"Raw":key==="ungraded"?"No grade stated":key.split(":").slice(1).join(" ")+" · seller claim";

// sectionOf(offer) is the board's own section for the row. Only rows the board
// already keeps as "needs checking" are lined up: excluded, sold and exact
// comparable rows keep their existing treatment.
function likelyMatches(offers,{cardId,clock=Date.now(),sectionOf}={}){
  const byId=new Map(),groups=new Map();
  if(!Array.isArray(offers)||typeof sectionOf!=="function")return {byId,groups:[]};
  for(const offer of offers){
    if(!offer||typeof offer.offer_id!=="string")continue;
    const cautions=wordingCautions(offer.title);
    byId.set(offer.offer_id,{cautions,lowPrice:false,group:null,rank:null,lowest:false});
    if(offer.card_id!==cardId||sectionOf(offer)!=="review")continue;
    const e=offerEvidence(offer,clock),identity=offer.identity_evidence;
    const numberMatched=Array.isArray(identity?.matched_fields)&&identity.matched_fields.includes("collector_number")&&
      (!Array.isArray(identity.conflicting_fields)||identity.conflicting_fields.length===0);
    const grade=gradeClass(e);
    if(!numberMatched||!grade||!e.hasPrice||!(offer.price_minor>0)||e.availability!=="available"||typeof offer.currency!=="string")continue;
    const key=`${offer.currency}|${grade}`;
    if(!groups.has(key))groups.set(key,{key,currency:offer.currency,grade,gradeLabel:gradeLabel(grade),offers:[]});
    groups.get(key).offers.push(offer);
  }
  const result=[];
  for(const group of groups.values()){
    if(group.offers.length<MIN_GROUP)continue;
    const mid=median(group.offers.map(o=>o.price_minor));
    const ranked=[];
    for(const offer of group.offers){
      const entry=byId.get(offer.offer_id);
      entry.lowPrice=offer.price_minor<mid*LOW_RATIO;
      if(entry.lowPrice)entry.cautions=[...entry.cautions,"price far below the other listings"];
      if(entry.cautions.length===0)ranked.push(offer);
    }
    // A caution keeps a listing out of the ranking; it stays visible with its warning.
    if(ranked.length<2)continue;
    ranked.sort((a,b)=>a.price_minor-b.price_minor||a.offer_id.localeCompare(b.offer_id));
    ranked.forEach((offer,index)=>Object.assign(byId.get(offer.offer_id),{group:group.key,rank:index+1,lowest:index===0}));
    result.push({key:group.key,currency:group.currency,grade:group.grade,gradeLabel:group.gradeLabel,count:ranked.length,
      minimum_minor:ranked[0].price_minor,maximum_minor:ranked.at(-1).price_minor,median_minor:Math.round(median(ranked.map(o=>o.price_minor))),
      cautioned:group.offers.length-ranked.length,offer_ids:ranked.map(o=>o.offer_id)});
  }
  result.sort((a,b)=>b.count-a.count||a.key.localeCompare(b.key));
  return {byId,groups:result};
}
module.exports={wordingCautions,likelyMatches,MIN_GROUP,LOW_RATIO};
