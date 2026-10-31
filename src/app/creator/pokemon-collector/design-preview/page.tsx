import {headers} from "next/headers";
import {notFound} from "next/navigation";
import DesignPreview from "@/components/creator/pokemon/live/DesignPreview";
export const dynamic="force-dynamic";
export default async function Page(){
  const h=await headers();
  if(process.env.K_SERVICE||process.env.CLOUD_RUN_JOB||process.env.POKEMON_CHAT_DESIGN_PREVIEW!=="true"||!/^127\.0\.0\.1:\d+$/.test(h.get("host")||""))notFound();
  return <DesignPreview/>;
}
