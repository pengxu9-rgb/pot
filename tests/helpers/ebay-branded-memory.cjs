'use strict';
// Real immutable GCS backend handle, with every HTTP operation intercepted in
// memory. The mutable controller provides failure/race seams; it cannot brand
// an arbitrary backend or change the handle's transport resource.
const {createGoogleObjectBackend}=require('../../src/lib/pokemon/googleObjectBackend.cjs');
const {memory}=require('./ebay-memory.cjs');
function brandedMemory(bucket,{endpoint='https://synthetic-storage.invalid'}={}){
 const controller=memory();
 const json=(value,status=200)=>new Response(status===204?null:JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
 const fetchImpl=async(address,options={})=>{
  const url=new URL(address),method=options.method||'GET';
  if(url.origin!==new URL(endpoint).origin)throw Error('synthetic transport boundary');
  const root='/storage/v1/b/'+bucket+'/o',upload='/upload/storage/v1/b/'+bucket+'/o';
  try{
   if(url.pathname===root&&method==='GET'){
    const page=await controller.listPage(url.searchParams.get('prefix')||'',url.searchParams.get('pageToken')||undefined);
    const versioned=url.searchParams.get('fields')==='items(name,generation,metageneration),nextPageToken';
    return json({items:page.names.map(name=>versioned?{name,generation:controller.map.get(name)?.generation,metageneration:'1'}:{name}),
     ...(page.cursor?{nextPageToken:page.cursor}:{})});
   }
   if(url.pathname===upload&&method==='POST'){
    const generation=await controller.write(url.searchParams.get('name'),JSON.parse(options.body),url.searchParams.get('ifGenerationMatch'));
    return json({generation});
   }
   if(!url.pathname.startsWith(root+'/'))throw Error('synthetic unexpected path');
   const key=decodeURIComponent(url.pathname.slice(root.length+1));
   if(method==='DELETE'){await controller.remove(key,url.searchParams.get('ifGenerationMatch'));return json(null,204);}
   if(method!=='GET')throw Error('synthetic unexpected method');
   if(url.searchParams.get('alt')==='media'){
    const row=await controller.read(key);
    if(!row)return json({},404);
    if(row.generation!==url.searchParams.get('generation'))return json({},412);
    return json(row.value);
   }
   const row=controller.map.get(key);
   return row?json({generation:row.generation,size:String(Buffer.byteLength(JSON.stringify(row.value)))}):json({},404);
  }catch(error){if(error.code==='state_version_conflict')return json({},412);throw error;}
 };
 controller.backend=createGoogleObjectBackend({bucket,endpoint,getToken:async()=>null,fetchImpl});
 return controller;
}
module.exports={brandedMemory};
