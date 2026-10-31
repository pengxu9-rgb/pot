import {NextResponse} from "next/server";
// No practice commerce endpoint is reachable from the connected collector.
export async function POST(){return NextResponse.json({error:"route_not_found"},{status:404,headers:{"Cache-Control":"no-store"}});}
