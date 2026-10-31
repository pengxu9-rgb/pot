import type {Metadata} from "next";
import "@/styles/globals.css";
export const metadata:Metadata={title:"Pot · Your card agent",description:"Private Pokémon card research and seller comparison."};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>;}
