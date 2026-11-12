'use strict';
const {createHash}=require('node:crypto');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
// Deliberately narrow. These are user-reported card holdings / paused budget
// preferences, never marketplace observations. Notes and unknown fields do not
// qualify. This is not a classifier based on absence of the word "eBay".
function independentPersonal(v,kind){
 const collection=kind==='collection_items';if(!collection&&kind!=='price_alerts')return false;
 const extra=collection?['quantity','notes','ownership_attested']:['market','currency','threshold_minor','monitoring_consent','basis','unit_id','evaluation_status'];
 if(!exact(v,['schema','id','card_id','condition',...extra,'source','ownership_verified','transaction_verified','version','createdAt','updatedAt','expiresAt','input_sha256'])||
   v.schema!==(collection?'pokemon.personal-collection.v1':'pokemon.price-alert-preference.v1')||v.source!=='user_reported'||
   !uuid(v.id)||typeof v.card_id!=='string'||v.card_id.length>240||!/^(ja|en):[^\s:|]+:[^\s:|]+:[^\s:|]+$/.test(v.card_id)||
   v.ownership_verified!==false||v.transaction_verified!==false||!Number.isSafeInteger(v.version)||v.version<0||
   ![v.createdAt,v.updatedAt,v.expiresAt].every(Number.isFinite)||v.updatedAt<v.createdAt||v.expiresAt<=v.createdAt||v.expiresAt>v.createdAt+30*86400000)return false;
 const c=v.condition;if(!exact(c,['kind','description','grade_company','grade']))return false;
 if(c.kind==='unspecified'){if(c.description!==null||c.grade_company!==null||c.grade!==null)return false;}
 else if(c.kind==='raw'){if(!['unknown','near_mint','lightly_played','moderately_played','heavily_played','damaged'].includes(c.description)||c.grade_company!==null||c.grade!==null)return false;}
 else if(c.kind==='graded'){if(c.description!==null||!['PSA','BGS','CGC','SGC','ACE'].includes(c.grade_company)||typeof c.grade!=='string'||!/^\d{1,2}(?:\.5)?$/.test(c.grade)||Number(c.grade)>10)return false;}
 else return false;
 const normalizedCondition={kind:c.kind,description:c.description,grade_company:c.grade_company,grade:c.grade};let values;
 if(collection){if(!Number.isInteger(v.quantity)||v.quantity<1||v.quantity>999||v.notes!==''||v.ownership_attested!==true)return false;values={condition:normalizedCondition,quantity:v.quantity,notes:'',ownership_attested:true};}
 else{if(!['JP','HK','US'].includes(v.market)||!['JPY','HKD','USD'].includes(v.currency)||!Number.isInteger(v.threshold_minor)||v.threshold_minor<=0||v.threshold_minor>1000000000||v.monitoring_consent!==true||v.basis!=='listing_ask'||v.unit_id!==null||v.evaluation_status!=='paused_requires_verified_feed_and_unit')return false;values={condition:normalizedCondition,market:v.market,currency:v.currency,threshold_minor:v.threshold_minor,monitoring_consent:true};}
 const input={id:v.id,...(v.version?{version:v.version-1}:{card_id:v.card_id}),...values};
 return v.input_sha256===createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
function unknownEbayDerivatives(doc){
 let nodes=0;
 function visit(v,depth=0,listing=false){
  if(++nodes>50000||depth>40)return true;
  if(!v||typeof v!=='object')return false;
  if(Array.isArray(v))return v.some(a=>visit(a,depth+1,listing));
  if(v.ebayDeletionReviewRequired===true)return true;
  if(v.commerceAnchor!=null||v.commercePending!=null)return true;
  if(v.commerce?.platforms?.some?.(p=>['ebay','ebay_us'].includes(p?.source)))return true;
  for(const [key,value] of Object.entries(v)){
   if(!listing&&['text','title','notes','note','question'].includes(key)&&typeof value==='string'&&/\bebay(?:_us)?\b/i.test(value.normalize('NFKC')))return true;
   if(visit(value,depth+1,listing||['offers','listings','offer','listing','selected_offer'].includes(key)))return true;
  }
  return false;
 }
 return visit(doc);
}
module.exports={independentPersonal,unknownEbayDerivatives};
