import {NextRequest,NextResponse} from "next/server";
import {demoRuntime,demoCookieName,validDemoSession,requestAllowed} from "@/lib/pokemon/demoRuntime";
const {enabled}=require("@/lib/pokemon/shopifyBuyingServer.cjs");
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(status:number,value:unknown)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
export async function POST(req:NextRequest){
 try{
  if(!requestAllowed(req.headers)||req.nextUrl.search)return json(403,{error:"collector_caller_denied"});
  if(!enabled())return json(403,{error:"shopify_buying_disabled"});
  const service=demoRuntime(),session=req.cookies.get(demoCookieName())?.value||"";
  if(!await validDemoSession(service.directory,session))return json(403,{error:"collector_caller_denied"});
  const reader=req.body?.getReader();if(!reader)return json(400,{error:"invalid_shopify_choice_request"});
  const parts:Uint8Array[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>16384){await reader.cancel();return json(413,{error:"request_too_large"});}parts.push(part.value);}}
  finally{reader.releaseLock();}
  let payload;try{payload=JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{return json(400,{error:"invalid_shopify_choice_request"});}
  if(!service.shopifyBuying)return json(503,{error:"shopify_choice_unavailable"});
  const deadline=Date.now()+35000,signal=AbortSignal.any([req.signal,AbortSignal.timeout(35000)]);
  return json(200,await service.shopifyBuying.invoke({demoSession:session},payload,{signal,deadline}));
 }catch(error){
  const code=(error as {code?:string})?.code||(error instanceof Error?error.message:"");
  const denied=["collector_caller_denied","shopify_buying_disabled","invalid_shopify_buying_configuration"];
  if(denied.includes(code))return json(403,{error:code});
  if(code==="invalid_shopify_choice_request")return json(400,{error:code});
  if(["shopify_choice_version_conflict","shopify_choice_busy","shopify_choice_expired","shopify_choice_identity_changed","shopify_choice_identity_conflict","shopify_choice_set_aside","shopify_choice_offer_unavailable","shopify_choice_evidence_expired","logical_turn_in_progress","chat_not_found","shopify_listing_changed","shopify_listing_unavailable","shopify_product_changed"].includes(code))return json(409,{error:code});
  if(code==="shopify_rate_limited"){
   const wait=(error as {retryAfter?:unknown})?.retryAfter,seconds=Number.isSafeInteger(wait)&&(wait as number)>=1&&(wait as number)<=3600?wait as number:null;
   return NextResponse.json({error:code,retry_after:seconds},{status:429,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...(seconds?{"Retry-After":String(seconds)}:{})}});
  }
  // Never echo provider bodies, merchant data or storage details into history/errors.
  return json(503,{error:"shopify_choice_unavailable"});
 }
}
