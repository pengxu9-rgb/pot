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
  ["not an original card",/\b(?:pr[o0]x(?:y|ies)|custom(?:\s+made)?|hand\s?made|home\s?made|fan\s?made|replicas?|reprints?|fan\s?art|orica|fake|counterfeit|unofficial|novelty|metal\s+(?:gold\s+)?card|gold\s+metal)\b|オリカ|プロキシ|自作|レプリカ|非公式/iu],
  ["seller points to the photos or description",/\b(?:read|see|check)\s+(?:the\s+)?(?:first\s+|1st\s+)?(?:pics?|pictures?|photos?|images?|desc(?:ription)?)\b|\bas\s+(?:is|pictured|shown)\b|画像参照|説明文?必読|写真(?:を)?(?:ご)?確認/iu],
  ["damage mentioned",/\b(?:damaged?|creased?|creases|bent|bends?|torn|tears?|dent(?:s|ed)?|scratch(?:es|ed)?|water\s?damage|heavily\s+played|heavy\s+play|poor\s+condition|dmg)\b|傷あり|傷有り?|キズあり|キズ有り?|折れ|凹み|ジャンク|難あり/iu],
  ["more than one card or a choice of cards",/\b(?:lot\s+of|set\s+of\s+[2-9]\d*|[2-9]\d*\s*(?:card|cards)\s+lot|cards?\s+lot|(?:[2-9]|[1-9]\d+)\s+copies|bundle|bulk|playset|choose\s+your|pick\s+your|you\s+pick|x\s?[2-9]\d*(?!\s*\/)|[2-9]\d*\s?x)\b|[×✕]\s?[2-9]|まとめ売り|セット売り|\d+枚セット/iu],
  ["not the card itself",/\b(?:empty\s+(?:slab|case)|(?:label|case|slab)\s+only|display\s+case|code\s+card|digital|jumbo|oversized|sticker|art\s+print|poster)\b|ケースのみ|空スラブ|ラベルのみ/iu],
];
// A seller ruling a problem out is not a warning sign. This is deliberately
// narrow, because wrongly ignoring a warning is worse than a spare caution:
//  - damage nouns after a negator, continued only by or/and/nor (with commas
//    inside such a list): "no bends or creases", "no scratches, dents or creases";
//  - one condition word straight after a negator: "not damaged", "not creased";
//  - "<damage noun> free" unless it is the start of "free shipping" and the like;
//  - "not a proxy", "not the jumbo": one word, never a list.
// Anything after a plain comma is a new statement: "no creases, bent corner",
// "no damage, replica" and "NM, no creases, custom" all keep their caution.
const DAMAGE_NOUN="(?:damages?|creases?|bends?|dents?|scratch(?:es)?|whitening|tears?)";
const NEGATOR="(?:not?|non|never|without|free\\s+of|zero)\\s+(?:(?:a|an|any|the|visible|major|minor|obvious)\\s+)*";
const NEGATED=new RegExp(
  "\\b"+NEGATOR+DAMAGE_NOUN+"(?:(?:\\s*,\\s*"+DAMAGE_NOUN+"){0,4}\\s*,?\\s+(?:or|and|nor)\\s+"+DAMAGE_NOUN+")?\\b"+
  "|\\b"+NEGATOR+"(?:damaged|creased|bent|dented|scratched|torn)\\b"+
  "|\\b(?:damage|crease|scratch|dent|bend|tear)[\\s-]free\\b(?!\\s+(?:shipping|ship|delivery|postage|post|gift|returns?|top\\s?loader|sleeves?|p\\s?&\\s?p))"+
  "|\\b(?:not|never)\\s+(?:a\\s+|an\\s+|the\\s+)?(?:prox(?:y|ies)|fake|reprint|replica|custom|jumbo|oversized)\\b"+
  "|(?:傷|キズ|折れ|凹み)(?:(?:や|、|・|と)(?:傷|キズ|折れ|凹み)){0,3}\\s?は?(?:なし|無し|ありません|無い)","giu");
// Real card names that contain a warning word. The chosen card's own name is
// removed as well, so a card that is not listed here is still not accused of
// being a proxy, a lot or damaged by its own name.
const NAME_COLLISIONS=/\b(?:custom\s+catcher|iron\s+bundle|bent\s+spoon|torn\s+world|digital\s+(?:rain|hazard)|custom\s+label)\b|ジャンクアーム/giu;
const text=v=>typeof v==="string"?v.normalize("NFKC"):"";
const escape=v=>v.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
function wordingCautions(title,cardName){
  let t=text(title).replace(NAME_COLLISIONS," ").replace(NEGATED," ");
  const name=text(cardName).trim();
  if(name.length>=3)t=t.replace(new RegExp(escape(name).replace(/\s+/g,"\\s+"),"giu")," ");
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
    // A title with two grades, or a qualified grade claim, has no grade class to compare within. `review_required`
    // alone is not that signal: the marketplace backend sets it on every ungraded listing and on plain title claims.
    const g=offer.grade||{},unclear=g.evidence==="ambiguous_seller_title_claim"||Array.isArray(g.review_reasons)&&g.review_reasons.some(r=>AMBIGUOUS_GRADE.has(r));
    const grade=unclear?null:gradeClass(e);
    if(!numberMatched||!grade||!e.hasPrice||!(offer.price_minor>0)||e.availability!=="available"||typeof offer.currency!=="string")continue;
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
module.exports={wordingCautions,likelyMatches,MIN_GROUP,LOW_RATIO,MAX_LOW_SHARE};
