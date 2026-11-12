'use strict';
// Synthetic REST transaction fixture: immutable snapshots, read-set conflicts,
// updateTime/create preconditions, atomic commits, and selectable pessimistic
// writer serialization. This does not contact or emulate production quotas.
const path=require('node:path');
const modulePath=process.env.POT_EBAY_SERVICE_ENTRY?path.resolve(path.dirname(process.env.POT_EBAY_SERVICE_ENTRY),'../../src/lib/pokemon/ebayFirestoreDeletion.cjs'):path.resolve(__dirname,'../../src/lib/pokemon/ebayFirestoreDeletion.cjs');
const {createFirestoreRestBackend,createFirestoreDeletion,encodeFields,decodeFields,CONTROL}=require(modulePath);
const KEY='synthetic-hash-key-for-privacy-tests-only';
function firestoreMemory({now=()=>1900000000000,serializeWrites=true,hook=async()=>{},initialize=true}={}){
 const resource='projects/pivota-prod/databases/pot-ebay-deletion',prefix=resource+'/documents/',map=new Map(),transactions=new Map(),calls=[];let version=0,txCounter=0,tail=Promise.resolve();
 const stamp=()=>`2026-11-04T00:00:00.${String(++version).padStart(9,'0')}Z`;
 const put=(path,value)=>{const row={value:structuredClone(value),updateTime:stamp()};map.set(path,row);return row;};
 const canonical=value=>{
  if(Array.isArray(value))return value.map(canonical);if(!value||typeof value!=='object')return value;
  const result=Object.fromEntries(Object.entries(value).map(([key,v])=>[key,canonical(v)]));
  if(result.arrayValue&&Array.isArray(result.arrayValue.values)&&result.arrayValue.values.length===0)delete result.arrayValue.values;
  if(result.mapValue?.fields&&Object.keys(result.mapValue.fields).length===0)delete result.mapValue.fields;return result;
 };
 const document=(path,row)=>({name:prefix+path,fields:canonical(encodeFields(row.value)),createTime:row.updateTime,updateTime:row.updateTime});
 const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
 const fetchImpl=async(address,options)=>{
  if(!address.startsWith('https://firestore.googleapis.com/v1/'+prefix.slice(0,-1)+':')||options.method!=='POST'||options.redirect!=='error')throw Error('synthetic_firestore_scope');
  const action=address.slice(address.lastIndexOf(':')+1),body=JSON.parse(options.body);calls.push({action,body:structuredClone(body),address});
  await hook({phase:'before',action,body,map,put,transactions,calls});
  if(action==='listCollectionIds'){
   if(Object.keys(body).length!==1||body.pageSize!==1)throw Error('synthetic_metadata_scope');
   const collectionIds=[...new Set([...map.keys()].map(name=>name.split('/')[0]))].sort().slice(0,1);
   return reply(collectionIds.length?{collectionIds}:{});
  }
  if(action==='beginTransaction'){
   const readOnly=!!body.options.readOnly;let release=()=>{};
   if(!readOnly&&serializeWrites){const prior=tail;tail=new Promise(resolve=>{release=resolve;});await prior;}
   const token=Buffer.from('synthetic-transaction-'+(++txCounter)).toString('base64');transactions.set(token,{snapshot:new Map(map),reads:new Map(),readOnly,release});return reply({transaction:token});
  }
  const tx=transactions.get(body.transaction);if(!tx)return reply({error:{status:'ABORTED'}},409);
  if(action==='rollback'){transactions.delete(body.transaction);tx.release();return reply({});}
  if(action==='batchGet'){
   const result=body.documents.map(name=>{if(!name.startsWith(prefix))throw Error('synthetic_cross_database');const path=name.slice(prefix.length),row=tx.snapshot.get(path);tx.reads.set(path,row?.updateTime??null);return row?{found:document(path,row),readTime:'2026-11-04T00:00:01Z'}:{missing:name,readTime:'2026-11-04T00:00:01Z'};}).reverse();
   const changed=await hook({phase:'afterBatch',action,body,result,map,put,transactions,calls});return reply(changed||result);
  }
  if(action==='runQuery'){
   const q=body.structuredQuery,collection=q.from[0].collectionId,filters=q.where?.compositeFilter?.filters.map(f=>f.fieldFilter)||[q.where?.fieldFilter];
   let rows=[...tx.snapshot].filter(([path])=>path.startsWith(collection+'/'));
   for(const filter of filters){if(!filter)continue;const field=filter.field.fieldPath;if(!['runnableAt','reviewAt','sequence'].includes(field))throw Error('synthetic_query_scope');const bound=Number(filter.value.integerValue);if(filter.op==='LESS_THAN_OR_EQUAL')rows=rows.filter(([,row])=>row.value[field]<=bound);else if(filter.op==='GREATER_THAN')rows=rows.filter(([,row])=>row.value[field]>bound);else throw Error('synthetic_query_operator');}
   const order=q.orderBy[0].field.fieldPath;if(!['runnableAt','reviewAt','sequence'].includes(order))throw Error('synthetic_query_scope');
   rows.sort(([a,x],[b,y])=>x.value[order]-y.value[order]||a.localeCompare(b));
   return reply(rows.slice(0,q.limit).map(([path,row])=>({document:document(path,row),readTime:'2026-11-04T00:00:01Z'})));
  }
  if(action==='commit'){
   if(tx.readOnly)throw Error('synthetic_write_in_readonly');
   for(const [path,readVersion] of tx.reads)if((map.get(path)?.updateTime??null)!==readVersion){transactions.delete(body.transaction);tx.release();return reply({error:{status:'ABORTED'}},409);}
   for(const write of body.writes){const path=write.update.name.slice(prefix.length),old=map.get(path),condition=write.currentDocument;if(!write.update.name.startsWith(prefix)||condition.exists===false&&old||condition.updateTime&&old?.updateTime!==condition.updateTime){transactions.delete(body.transaction);tx.release();return reply({error:{status:'ABORTED'}},409);}}
   const commitTime=stamp(),updates=body.writes.map(write=>({path:write.update.name.slice(prefix.length),value:decodeFields(write.update.fields),updateTime:commitTime}));
   for(const row of updates)map.set(row.path,{value:row.value,updateTime:row.updateTime});transactions.delete(body.transaction);tx.release();
   await hook({phase:'afterCommit',action,body,map,put,transactions,calls});return reply({commitTime,writeResults:updates.map(row=>({updateTime:row.updateTime}))});
  }
  throw Error('synthetic_firestore_action');
 };
 const backend=createFirestoreRestBackend({fetchImpl,getToken:async()=>null}),ledger=createFirestoreDeletion({backend,hashKey:KEY,now});
 if(initialize)put(CONTROL,ledger.bootstrapControlValue());return {backend,ledger,map,put,calls,transactions,resource,fetchImpl};
}
module.exports={firestoreMemory};
