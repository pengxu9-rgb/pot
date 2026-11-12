'use strict';
// Synthetic smoke only. Reroute fixed provider hosts to the local fixture server.
const original=global.fetch;
const fixture=process.env.POT_EBAY_SMOKE_FIXTURE;
const u=new URL(fixture);
if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('invalid_smoke_fixture');
const dns=require('node:dns'),nativeLookup=dns.lookup;
require('../helpers/offline-network-guard.cjs');
const guardedLookup=dns.lookup;
// The real Cloud Run entrypoint binds all interfaces. Connections stay loopback-only.
dns.lookup=(host,...args)=>host==='0.0.0.0'?nativeLookup.call(dns,host,...args):guardedLookup.call(dns,host,...args);
const guarded=global.fetch;
global.fetch=(input,options)=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
  if(['metadata.google.internal','storage.googleapis.com','firestore.googleapis.com','api.ebay.com'].includes(url.hostname))
    return guarded(fixture+'/?target='+encodeURIComponent(url.href),options);
  if(url.hostname!=='127.0.0.1')throw Error('offline_network_denied');
  return original(input,options);
};
