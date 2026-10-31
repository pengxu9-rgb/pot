import {NextRequest,NextResponse} from 'next/server';
import {demoRuntime,demoCookieName,validDemoSession,requestAllowed} from '@/lib/pokemon/demoRuntime';
const {betaScope}=require('@/lib/pokemon/betaScope.cjs');
const {commerceConfiguration}=require('@/lib/pokemon/commerceContract.cjs');
const {fetchSellerPhotoManifest}=require('@/lib/pokemon/sellerPhotoManifestProxy.cjs');
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
export async function POST(req:NextRequest){
 try{
  if(betaScope()||!requestAllowed(req.headers)||req.nextUrl.search)return NextResponse.json({error:'seller_photo_unavailable'},{status:404,headers});
  const reader=req.body?.getReader();if(!reader)throw Error('invalid');const parts:Uint8Array[]=[];let size=0;
  try{for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>1024){await reader.cancel();throw Error('invalid');}parts.push(r.value);}}finally{reader.releaseLock();}
  const payload=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).join(',')!=='offer_id')throw Error('invalid');
  const service=demoRuntime(),session=req.cookies.get(demoCookieName())?.value||'';
  const value=await fetchSellerPhotoManifest({offerId:payload.offer_id,session,callerAllowed:true,beta:false,validSession:(v:string)=>validDemoSession(service.directory,v),configuration:commerceConfiguration,fetchImpl:fetch,signal:req.signal});
  return NextResponse.json(value,{status:200,headers});
 }catch{return NextResponse.json({error:'seller_photo_unavailable'},{status:404,headers});}
}
