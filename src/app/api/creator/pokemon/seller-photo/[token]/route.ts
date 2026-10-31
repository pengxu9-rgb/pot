import {NextRequest,NextResponse} from 'next/server';
import {demoRuntime,demoCookieName,validDemoSession,previewOrigin} from '@/lib/pokemon/demoRuntime';
const {betaScope}=require('@/lib/pokemon/betaScope.cjs');
const {commerceConfiguration}=require('@/lib/pokemon/commerceContract.cjs');
const {fetchSellerPhoto}=require('@/lib/pokemon/sellerPhotoProxy.cjs');
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':'sandbox','Referrer-Policy':'no-referrer'};
export async function GET(req:NextRequest,{params}:{params:Promise<{token:string}>}){
  try{
    // The current private browsing beta has no approved seller-media backend.
    // Refuse before resolving configuration or making any outbound connection.
    if(betaScope())return NextResponse.json({error:'seller_photo_unavailable'},{status:404,headers});
    const {token}=await params,service=demoRuntime();
    const body=await fetchSellerPhoto({token,session:req.cookies.get(demoCookieName())?.value||'',host:req.headers.get('host'),fetchSite:req.headers.get('sec-fetch-site'),query:req.nextUrl.search,origin:previewOrigin(),beta:false,validSession:(session:string)=>validDemoSession(service.directory,session),configuration:commerceConfiguration,fetchImpl:fetch,signal:req.signal});
    return new NextResponse(new Uint8Array(body),{status:200,headers:{...headers,'Content-Type':'image/png','Content-Length':String(body.length)}});
  }catch{return NextResponse.json({error:'seller_photo_unavailable'},{status:404,headers});}
}
