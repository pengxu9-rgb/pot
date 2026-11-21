"use client";
const {bnsSandboxDestination}=require("@/lib/pokemon/bnsChatState.cjs");
// Private-beta Buy&Ship sandbox quote preview (product owner, 2026-11-21): Hong Kong, or the United States with a two-letter
// state. No other destination is offered, and the request is refused before it is sent without a valid one.
export const SANDBOX_COUNTRIES=[["HK","Hong Kong"],["US","United States"]] as const;
export default function BnsSandboxDestination({country,region,busy=false,onCountry,onRegion,className}:{country:string;region:string;busy?:boolean;onCountry:(value:string)=>void;onRegion:(value:string)=>void;className?:string}){
  const supported=SANDBOX_COUNTRIES.some(([v])=>v===country),ready=!!bnsSandboxDestination(country,region);
  return <section aria-label="Buy&Ship sandbox quote destination">
    <div className={className}>
      <label>Sandbox quote destination<select aria-label="Sandbox quote destination" disabled={busy} value={supported?country:""} onChange={e=>onCountry(e.target.value)}>
        {!supported&&<option value="" disabled>Choose destination</option>}
        {SANDBOX_COUNTRIES.map(([v,label])=><option key={v} value={v}>{label}</option>)}
      </select></label>
      {country==="US"&&<label>US state<input aria-label="Sandbox quote US state" placeholder="CA" value={region} maxLength={2} disabled={busy} onChange={e=>onRegion(e.target.value.toUpperCase().replace(/[^A-Z]/g,""))}/></label>}
    </div>
    {!ready&&<p role="status">{country==="US"?"Enter a two-letter US state, such as CA, before requesting a sandbox quote.":"Choose Hong Kong or the United States before requesting a sandbox quote."}</p>}
  </section>;
}
