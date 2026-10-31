'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {fetchSellerPhoto,MAX_BYTES}=require('../src/lib/pokemon/sellerPhotoProxy.cjs');
const zlib=require('node:zlib'),sharp=require('sharp');
function crc32(bytes){let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return(crc^0xffffffff)>>>0;}
function chunk(name,data){const type=Buffer.from(name),length=Buffer.alloc(4),sum=Buffer.alloc(4);length.writeUInt32BE(data.length);sum.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([length,type,data,sum]);}
const head=Buffer.alloc(13);head.writeUInt32BE(1,0);head.writeUInt32BE(1,4);head[8]=8;head[9]=2;
const token='a'.repeat(64), session='synthetic-session', png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.from([0,255,0,0]))),chunk('IEND',Buffer.alloc(0))]);
function inputs(overrides={}){let calls=[];return {calls,args:{token,session,host:'127.0.0.1:3000',fetchSite:'same-origin',query:'',origin:'http://127.0.0.1:3000',beta:false,validSession:async()=>true,configuration:()=>({url:'http://127.0.0.1:8766',token:'synthetic-server-token-never-sent-to-browser'}),fetchImpl:async(url,opts)=>{calls.push({url,opts});return new Response(png,{status:200,headers:{'Content-Type':'image/png','Content-Length':String(png.length)}});},signal:new AbortController().signal,...overrides}};}
test('private session makes only fixed same-origin server-mediated token request',async()=>{
 const {calls,args}=inputs(),body=await fetchSellerPhoto(args);assert.deepEqual(await sharp(body).raw().toBuffer(),Buffer.from([255,0,0]));assert.equal(calls.length,1);assert.equal(calls[0].url,'http://127.0.0.1:8766/commerce/seller-photo/'+token);assert.equal(calls[0].opts.redirect,'error');assert.equal(calls[0].opts.headers['X-Commerce-Owner'],crypto.createHash('sha256').update('pokemon-commerce:'+session).digest('hex'));
});
test('beta, invalid session, token, host, cross-site, and query are denied before any fetch',async()=>{
 for(const bad of [{beta:true},{validSession:async()=>false},{token:'../other'},{token:'A'.repeat(64)},{query:'?url=https://example.invalid'},{host:'evil.test'},{fetchSite:'cross-site'},{fetchSite:null},{session:''}]){
  const {args,calls}=inputs(bad);await assert.rejects(fetchSellerPhoto(args));assert.equal(calls.length,0,JSON.stringify(bad));
 }
});
test('bad upstream status, redirected, content type, size and PNG signature are refused',async()=>{
 const cases=[()=>new Response(null,{status:404}),()=>new Response(png,{headers:{'content-type':'image/jpeg'}}),()=>new Response(Buffer.alloc(70),{headers:{'content-type':'image/png'}}),()=>new Response(png,{headers:{'content-type':'image/png','content-length':String(MAX_BYTES+1)}}),()=>new Response(Buffer.alloc(MAX_BYTES+1),{headers:{'content-type':'image/png'}})];
 for(const fake of cases){const {args}=inputs({fetchImpl:async()=>fake()});await assert.rejects(fetchSellerPhoto(args),/unavailable/);}
 const {args}=inputs({fetchImpl:async()=>{throw Error('redirect blocked');}});await assert.rejects(fetchSellerPhoto(args));
});

test('corrupt, truncated, trailing/polyglot, metadata and compressed oversized PNGs are rejected',async()=>{
 const invalidCRC=Buffer.from(png);invalidCRC[20]^=1;
 const hugeHead=Buffer.from(head);hugeHead.writeUInt32BE(99999,0);
 const candidates=[png.subarray(0,png.length-1),Buffer.concat([png,Buffer.from('<script>')]),invalidCRC,Buffer.concat([png.subarray(0,33),chunk('tEXt',Buffer.from('tracking')),png.subarray(33)]),Buffer.concat([png.subarray(0,8),chunk('IHDR',hugeHead),png.subarray(33)]),Buffer.concat([png.subarray(0,33),chunk('IDAT',zlib.deflateSync(Buffer.alloc(1000000))),chunk('IEND',Buffer.alloc(0))])];
 for(const data of candidates){const {args}=inputs({fetchImpl:async()=>new Response(data,{headers:{'content-type':'image/png'}})});await assert.rejects(fetchSellerPhoto(args));}
});

test('an aborted caller stops a non-terminating response stream before decode',async()=>{
 const controller=new AbortController();let cancelled=false;const stream=new ReadableStream({pull(){return new Promise(()=>{});},cancel(){cancelled=true;}});
 const {args}=inputs({signal:controller.signal,fetchImpl:async()=>new Response(stream,{headers:{'content-type':'image/png'}})});
 const work=fetchSellerPhoto(args);setTimeout(()=>controller.abort(),10);await assert.rejects(work);assert.equal(cancelled,true);
});
