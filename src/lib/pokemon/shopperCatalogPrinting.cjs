"use strict";
const fs=require('node:fs'),path=require('node:path');
let species;
function speciesNames(){
 if(species)return species;
 const relative='commerce-backend/pokemon_index/pokemon-species-names-en-ja-v1.json';
 // The source checkout contains both services. The composed private image
 // installs this reviewed commerce asset alongside the Next application.
 for(const root of [process.cwd(),path.dirname(process.cwd()),path.resolve(__dirname,'../../..')]){
  try{
   const data=JSON.parse(fs.readFileSync(path.join(root,relative),'utf8'));
   if(data.schema==='pot.pokemon-species-names.en-ja.v1'&&data.records?.length===1025){species=data.records;return species;}
  }catch(error){if(error.code!=='ENOENT')throw error;}
 }
 return [];
}

const normalize=value=>value.trim().normalize('NFKC').toLowerCase();
const numberKey=value=>value.toUpperCase().replace(/\d+/g,n=>String(Number(n)));
const numberPattern=/^(?:[a-z]?\d{1,4}[a-z]?)\/(?:[a-z]?\d{1,4}[a-z]?)$/i;
let terms,pattern;
function names(){
 if(terms)return terms;
 const records=speciesNames();
 if(!records.length)return new Map();
 terms=new Map(records.flatMap(r=>[[normalize(r[1]),r],[normalize(r[2]),r]]));
 return terms;
}
function singleTitleSpecies(title){
 const table=names();
 if(!table.size)return null;
 if(!pattern){
  const escaped=Array.from(table.keys()).sort((a,b)=>b.length-a.length).map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  pattern=new RegExp('(?<![\\p{L}\\p{N}])(?:'+escaped.join('|')+')(?![\\p{L}\\p{N}])','giu');
 }
 const found=new Set(Array.from(title.normalize('NFKC').matchAll(pattern),m=>table.get(normalize(m[0]))));
 return found.size===1?[...found][0]:null;
}
// Reviewed catalog name/code pair for the English vintage title family.
const englishNamedRelease=/^(.+?) (?:team rocket|base5)$/iu;
// Accept a whole language + species + optional release code + full printed number.
// Other names, finish qualifiers and unsupported grammar keep the catalog's original search.
function printingSearch(query){
 const parts=query.trim().normalize('NFKC').split(/\s+/),lang=parts.shift()?.toLowerCase(),number=parts.pop();
 if(!['ja','en'].includes(lang) || !number || !numberPattern.test(number))return null;
 if(parts[0]?.toLowerCase()===lang)parts.shift();
 const namedRelease=lang==='en'?englishNamedRelease.exec(parts.join(' ')):null;
 if(namedRelease){
  const name=namedRelease[1];
  return {lang,name,number,set:'BASE5',query:`en ${name}`,filterPage:true};
 }
 const species=names();
 let native=species.get(normalize(parts.join(' '))),set=null;
 // "ex" and "V" are the card's type, never its set.
 if(!native && parts.length>1 && !/^(?:ex|gx|v|vmax|vstar)$/i.test(parts.at(-1)) && /^[A-Za-z][A-Za-z0-9.-]{0,14}$/.test(parts.at(-1))){
  set=parts.pop();
  if(species.has(normalize(set)))return null;
  native=species.get(normalize(parts.join(' ')));
 }
 // With no set code, the number itself finds the card, in one read (cardQuestion.cjs).
 if(!native||!set)return null;
 const name=native[lang==='ja'?2:1];
 return {lang,name,number,set,query:[lang,name,set,number].join(' ')};
}
function matchedPage(value,plan,query,offset,limit){
 if(!plan)return value;
 const matches=c=>c.language===plan.lang && normalize(c.name)===normalize(plan.name) &&
   numberKey(c.collector_number)===numberKey(plan.number) && (!plan.set || normalize(c.set_code)===normalize(plan.set));
 if(plan.set&&!plan.filterPage){
  if(!value.cards.every(matches))throw Object.assign(Error('invalid_live_catalog_response'),{code:'invalid_live_catalog_response'});
  return {...value,query};
 }
 // A popular species may have hundreds of printings. Avoid unrestricted scans and
 // never present a truncated sample as the complete result for a printed number.
 if(value.total>limit)return {...value,query,total:0,total_before_source_scan_filter:0,offset,cards:[],needs_set_code:true};
 if(value.cards.length!==value.total)throw Object.assign(Error('invalid_live_catalog_response'),{code:'invalid_live_catalog_response'});
 const cards=value.cards.filter(matches);
 return {...value,query,total:cards.length,total_before_source_scan_filter:cards.length,offset,cards:cards.slice(offset,offset+12)};
}
module.exports={speciesNames,singleTitleSpecies,printingSearch,matchedPage};
