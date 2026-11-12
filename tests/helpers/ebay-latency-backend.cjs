'use strict';
// The actual immutable GCS factory handle with synthetic, generation-pinned
// metadata/media HTTP legs. No socket, token, credential or real store is used.
const {createHash}=require('node:crypto');
const {createGoogleObjectBackend}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {createDeletionAuthority,HEAD,RECEIPTS,RECEIPT_SCHEMA,proof}=require('../../src/lib/pokemon/ebayDeletionAuthority.cjs');
const {identityKeyId,identityHash,IDENTITY_SCHEMA}=require('../../src/lib/pokemon/ebayDeletion.cjs');
const {KEY}=require('./ebay-memory.cjs');
const ROOT='ebay-deletion/v1/tombstones/',TASKS='ebay-deletion/v1/tasks/';
function syntheticLatencyBackend({count=100,latencyMs=1,readConcurrency=16,hook=()=>{}}={}){
 const queueBucket='synthetic-latency-queue',authorityBucket='synthetic-latency-authority';
 const maps=new Map([[queueBucket,new Map()],[authorityBucket,new Map()]]),rows=[],keyId=identityKeyId(KEY);
 const stats={active:0,peak:0,starts:[],aborted:0};let serial=0;
 const put=(bucket,name,value)=>maps.get(bucket).set(name,{generation:String(++serial),value:structuredClone(value)});
 const wait=signal=>new Promise((resolve,reject)=>{
  const done=()=>{signal?.removeEventListener('abort',abort);resolve();};
  const timer=setTimeout(done,latencyMs);
  const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);stats.aborted++;reject(Error('synthetic_latency_abort'));};
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 });
 const fetchImpl=async(address,options={})=>{
  const url=new URL(address);if(url.origin!=='https://storage.googleapis.com'||(options.method||'GET')!=='GET')throw Error('synthetic_latency_scope');
  const match=/^\/storage\/v1\/b\/([a-z-]+)\/o(?:\/(.*))?$/.exec(url.pathname);if(!match||!maps.has(match[1]))throw Error('synthetic_latency_scope');
  const bucket=match[1],name=match[2]?decodeURIComponent(match[2]):null,media=url.searchParams.get('alt')==='media';
  const request={bucket,name,media,startedAt:Date.now()};stats.starts.push(request);stats.active++;stats.peak=Math.max(stats.peak,stats.active);
  try{
   await wait(options.signal);await hook({bucket,name,media,maps,put,stats});options.signal?.throwIfAborted();
   const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
   if(name===null){
    const prefix=url.searchParams.get('prefix'),cursor=url.searchParams.get('pageToken');
    const names=[...maps.get(bucket).keys()].filter(n=>n.startsWith(prefix)&&(!cursor||n>cursor)).sort(),page=names.slice(0,200);
    return reply({items:page.map(name=>({name})),...(names.length>page.length?{nextPageToken:page.at(-1)}:{})});
   }
   const row=maps.get(bucket).get(name);if(!row)return reply({},404);
   if(media)return row.generation===url.searchParams.get('generation')?reply(row.value):reply({},404);
   return reply({generation:row.generation,size:String(Buffer.byteLength(JSON.stringify(row.value)))});
  }finally{stats.active--;}
 };
 const backend=bucket=>createGoogleObjectBackend({bucket,getToken:async()=>null,fetchImpl,ioMs:5000});
 const queue=backend(queueBucket),authority=backend(authorityBucket),witness=createDeletionAuthority({queue,authority,hashKey:KEY,readConcurrency});
 for(let n=0;n<count;n++){
  const row={id:createHash('sha256').update('synthetic-latency-notification-'+n).digest('hex'),identitySchema:IDENTITY_SCHEMA,identityKeyId:keyId,identities:[identityHash('synthetic-latency-user-'+n,KEY)]};rows.push(row);
  const {id,...stone}=row,eventDate='2026-11-04T00:00:00Z',receivedAt=1900000000000;
  put(queueBucket,ROOT+id+'.json',stone);
  put(queueBucket,TASKS+id+'.json',{...row,eventDate,createdAt:receivedAt,status:'processed_current_scope',attempts:0,nextAt:0});
  put(authorityBucket,RECEIPTS+id+'.json',{schema:RECEIPT_SCHEMA,receipt:{...row,eventDate,receivedAt}});
 }
 const aggregate=proof(rows,KEY);put(authorityBucket,HEAD,witness.stableValue(aggregate.count,aggregate.digest));
 return {queue,authority,witness,rows,maps,put,stats,queueBucket,authorityBucket};
}
module.exports={syntheticLatencyBackend};
