'use strict';
const {createHash}=require('node:crypto');
const MAX_BYTES=2*1024*1024;
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
const sharp=require('sharp');
const {inflateSync}=require('node:zlib');
const {createReadAdmission}=require('./catalogReadAdmission.cjs');
const gateKey=Symbol.for('pivota.pokemon.seller-photo.admission.v1');
const gate=globalThis[gateKey]||(globalThis[gateKey]=createReadAdmission({maxQueued:8}));
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function validateStructure(bytes){
  if(bytes.length<57||bytes.length>MAX_BYTES||!bytes.subarray(0,8).equals(PNG))throw Error('seller_photo_unavailable');
  let pos=8,head=false,parts=0,finished=false,width=0,height=0,color=0;const compressed=[];
  while(pos<bytes.length){
    if(pos+12>bytes.length)throw Error('seller_photo_unavailable');
    const length=bytes.readUInt32BE(pos),end=pos+12+length;
    if(length>MAX_BYTES||end>bytes.length)throw Error('seller_photo_unavailable');
    const kind=bytes.toString('ascii',pos+4,pos+8),body=bytes.subarray(pos+8,pos+8+length),crc=bytes.readUInt32BE(pos+8+length);
    if(crc32(bytes.subarray(pos+4,pos+8+length))!==crc)throw Error('seller_photo_unavailable');
    if(kind==='IHDR'&&!head&&!parts&&pos===8&&length===13){
      head=true;width=body.readUInt32BE(0);height=body.readUInt32BE(4);color=body[9];
      if(width<1||width>1024||height<1||height>1024||body[8]!==8||![2,6].includes(body[9])||body[10]!==0||body[11]!==0||body[12]!==0)throw Error('seller_photo_unavailable');
    }else if(kind==='IDAT'&&head&&!finished){parts++;compressed.push(body);}
    else if(kind==='IEND'&&head&&parts&&length===0&&end===bytes.length){finished=true;}
    else throw Error('seller_photo_unavailable');
    pos=end;if(finished)break;
  }
  if(!finished)throw Error('seller_photo_unavailable');
  const input=Buffer.concat(compressed),row=1+width*(color===2?3:4),limit=row*height;let result;
  try{result=inflateSync(input,{maxOutputLength:limit+1,info:true});}catch{throw Error('seller_photo_unavailable');}
  if(result.buffer.length!==limit||result.engine.bytesWritten!==input.length)throw Error('seller_photo_unavailable');
  for(let y=0;y<height;y++)if(result.buffer[y*row]>4)throw Error('seller_photo_unavailable');
  return {width,height};
}
async function sanitizePhoto(bytes,signal){
  const expected=validateStructure(bytes);signal.throwIfAborted();
  const pipeline=sharp(bytes,{limitInputPixels:1024*1024,failOn:'warning',animated:false}).timeout({seconds:3});
  try{const meta=await pipeline.metadata();
    if(meta.format!=='png'||meta.width!==expected.width||meta.height!==expected.height||(meta.pages!==undefined&&meta.pages!==1)||meta.pageHeight)throw Error('seller_photo_unavailable');
    signal.throwIfAborted();const {data,info}=await pipeline.png().toBuffer({resolveWithObject:true});signal.throwIfAborted();
    if(info.format!=='png'||info.width!==expected.width||info.height!==expected.height||!data.length||data.length>MAX_BYTES)throw Error('seller_photo_unavailable');return data;
  }finally{pipeline.destroy();}
}
async function readWithDeadline(reader,signal){
  signal.throwIfAborted();let onAbort;
  const aborted=new Promise((_,reject)=>{onAbort=()=>reject(signal.reason);signal.addEventListener('abort',onAbort,{once:true});});
  try{return await Promise.race([reader.read(),aborted]);}
  catch(error){void reader.cancel().catch(()=>{});throw error;}
  finally{signal.removeEventListener('abort',onAbort);}
}
const shaOwner=session=>createHash('sha256').update('pokemon-commerce:'+session).digest('hex');
// The backend independently binds every token to its owner, offer and evidence.
// Never accept destination URLs or owner identities from the caller.
async function fetchSellerPhoto({token,session,host,fetchSite,query,origin,beta,validSession,configuration,fetchImpl,signal}){
  if(beta || typeof origin!=='string' || !session || typeof validSession!=='function' || !/^[a-f0-9]{64}$/.test(token||'') || query || fetchSite!=='same-origin')throw Error('seller_photo_denied');
  let expected;try{expected=new URL(origin);}catch{throw Error('seller_photo_denied');}
  if(host!==expected.host || !(await validSession(session)))throw Error('seller_photo_denied');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
  return gate.run(async()=>{
  const config=configuration();
  const response=await fetchImpl(config.url+'/commerce/seller-photo/'+token,{method:'GET',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+config.token,'X-Commerce-Owner':shaOwner(session)},signal:deadline});
  if(!response.ok || response.redirected || (response.headers.get('content-type')||'').toLowerCase()!=='image/png')throw Error('seller_photo_unavailable');
  const declared=response.headers.get('content-length');
  if(declared!==null && (!/^[0-9]+$/.test(declared) || Number(declared)>MAX_BYTES))throw Error('seller_photo_unavailable');
  const reader=response.body?.getReader();if(!reader)throw Error('seller_photo_unavailable');
  const chunks=[];let size=0;
  try{for(;;){deadline.throwIfAborted();const r=await readWithDeadline(reader,deadline);deadline.throwIfAborted();if(r.done)break;size+=r.value.length;if(size>MAX_BYTES){await reader.cancel();throw Error('seller_photo_unavailable');}chunks.push(r.value);}}finally{try{reader.releaseLock();}catch{}}
  const bytes=Buffer.concat(chunks);if(declared!==null && bytes.length!==Number(declared))throw Error('seller_photo_unavailable');
  deadline.throwIfAborted();return sanitizePhoto(bytes,deadline);
  },deadline);
}
module.exports={fetchSellerPhoto,MAX_BYTES,validateStructure};
