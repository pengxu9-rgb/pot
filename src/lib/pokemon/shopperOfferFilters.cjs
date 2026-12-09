"use strict";

const markets = [
  {id:"ebay_us",label:"eBay"}, {id:"snkrdunk",label:"SNKRDUNK"},
  {id:"mercari",label:"Mercari"}, {id:"shopify",label:"Shopify"},
  {id:"alt",label:"Alt",unavailable:true}, {id:"fanatics_collect",label:"Fanatics Collect",unavailable:true},
];
const gradeId = (company,value) => company+":"+value;
const choice = (id,label) => ({id,label});
function numericGrades(company) {
  const values=[];
  for(let half=20;half>=2;half--){
    if(company==="PSA"&&half===19)continue;
    const n=String(half/2);
    values.push(choice(gradeId(company,n),company+" "+n));
  }
  return values;
}
const groups=[
  {name:"PSA",choices:numericGrades("PSA")},
  {name:"BGS",choices:[choice("BGS:black_label","BGS 10 Black Label"),...numericGrades("BGS")]},
  {name:"CGC",choices:[choice("CGC:pristine","CGC Pristine 10"),choice("CGC:perfect","CGC Perfect 10"),...numericGrades("CGC")]},
  {name:"Other",choices:[choice("raw","Raw / ungraded"),choice("other","Other grader"),choice("unknown","Grade unknown or needs review")]},
];
const gradeChoices=groups.flatMap(group=>group.choices.map(g=>g.id));
const knownGrades=new Set(gradeChoices);
const defaultOfferFilters=()=>({markets:null,grades:null,estimateSnkrdunkFee:false});
const marketId=s=>s==="ebay"?"ebay_us":s;
function availableMarketIds(sources) {
  const enabled=new Set((sources || []).map(marketId));
  return markets.filter(m=>!m.unavailable&&enabled.has(m.id)).map(m=>m.id);
}
function selectionFor(saved,available){
  if(saved===null)return [...available];
  const includes=new Set(saved || []);
  return available.filter(id=>includes.has(id));
}
function toggleSelection(saved,id,available) {
  if(!available.includes(id))return saved;
  const selected=new Set(selectionFor(saved,available));
  if(selected.has(id))selected.delete(id);else selected.add(id);
  return selected.size===available.length ? null : available.filter(item=>selected.has(item));
}
function lowerGradeIds(group) {
  return group.choices.filter(option=>{
    const n=Number(option.id.split(":")[1]);
    return n>=1 && n<=8;
  }).map(option=>option.id);
}
function toggleGradeGroup(saved,ids) {
  const selected=new Set(selectionFor(saved,gradeChoices));
  const alreadyAll=ids.every(id=>selected.has(id));
  for(const id of ids){if(alreadyAll)selected.delete(id);else selected.add(id);}
  return selected.size===gradeChoices.length?null:gradeChoices.filter(id=>selected.has(id));
}
function gradeForOffer(offer) {
  const grade=offer?.grade;
  if(!grade)return "unknown";
  const company=typeof grade.company==="string"?grade.company.trim().toUpperCase():"";
  const special=typeof grade.special_label==="string"?grade.special_label.trim().toLowerCase().replace(/[ -]+/g,"_"):"";
  const reasons=Array.isArray(grade.review_reasons)?grade.review_reasons:[];
  if(reasons.some(reason=>reason!=="special_grade_label_requires_review") ||
     grade.review_required && !(special && reasons.length))return "unknown";
  if(grade.kind==="raw")return !company && !grade.value && !special ? "raw" : "unknown";
  if(!company || grade.kind!=null&&grade.kind!=="slab")return "unknown";
  const raw=String(grade.value??"").trim();
  if(!/^(?:10(?:\.0)?|[1-9](?:\.[05])?)$/.test(raw))return "unknown";
  const value=Number(raw);
  if(special) {
    if(value!==10)return "unknown";
    if(company==="BGS"&&special==="black_label")return "BGS:black_label";
    if(company==="CGC"&&(special==="pristine"||special==="perfect"))return "CGC:"+special;
    if(company!=="BGS"||special!=="pristine")return "unknown";
  }
  if(!["PSA","BGS","CGC"].includes(company))return "other";
  const id=gradeId(company,String(value));
  return knownGrades.has(id)?id:"unknown";
}
// The one PSA grade a grade filter names ("10" for PSA 10 alone); null for any other selection, "" for no filter.
function singlePsaGrade(grades) {
  if(grades===null)return "";
  return Array.isArray(grades)&&grades.length===1&&/^PSA:\d+(?:\.5)?$/.test(grades[0])?grades[0].slice(4):null;
}
function matchesOfferFilters(offer,filters,sources) {
  const available=availableMarketIds(sources),id=marketId(offer?.source);
  if(!available.includes(id)||filters.markets!==null&&!filters.markets.includes(id))return false;
  return filters.grades===null || filters.grades.includes(gradeForOffer(offer));
}
// The input is the seller's item amount in its native minor units. Round once,
// half up, to a whole minor unit before adding the optional comparison estimate.
function snkrdunkReferenceEstimate(offer,enabled) {
  const originalMinor=offer?.price_minor, currency=offer?.currency;
  if(!enabled||offer?.source!=="snkrdunk"||!Number.isSafeInteger(originalMinor)||originalMinor<0||
      typeof currency!=="string"||!/^[A-Z]{3}$/.test(currency))return null;
  const price=BigInt(originalMinor);
  const fee=(price*35n+500n)/1000n, estimated=price+fee;
  if(estimated>BigInt(Number.MAX_SAFE_INTEGER))return null;
  return {currency,originalMinor,feeMinor:Number(fee),estimatedMinor:Number(estimated)};
}
// The PSA grade the shown listings are for: the Grade filter's when the shopper set one (its single PSA grade, or none),
// else the chat's own. One rule for every caller (structural review 2026-12-09: it was copied at nine call sites).
function requestedGrade(filters,otherwise) {
  return filters?.customGrade ? filters.researchGrade || "" : otherwise;
}
module.exports={requestedGrade,markets,groups,gradeChoices,defaultOfferFilters,availableMarketIds,selectionFor,toggleSelection,lowerGradeIds,toggleGradeGroup,gradeForOffer,matchesOfferFilters,singlePsaGrade,snkrdunkReferenceEstimate};
