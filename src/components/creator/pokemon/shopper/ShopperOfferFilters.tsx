"use client";

import {useEffect,useId,useRef,useState} from "react";
import {ChevronDown,RotateCcw} from "lucide-react";
import s from "./ShopperOfferFilters.module.css";
const {
  markets,groups,gradeChoices,availableMarketIds,defaultOfferFilters,selectionFor,toggleSelection,lowerGradeIds,toggleGradeGroup,
}=require("@/lib/pokemon/shopperOfferFilters.cjs");

export type ShopperOfferFilterValue={markets:string[]|null;grades:string[]|null;estimateSnkrdunkFee:boolean};
type Props={value:ShopperOfferFilterValue;sources:string[];crossCardEbayOnly?:boolean;onChange:(updated:ShopperOfferFilterValue)=>void};
type Market={id:string;label:string;unavailable?:boolean};
type Grade={id:string;label:string};
type Kind="markets"|"grades";

export default function ShopperOfferFilters({value,sources,crossCardEbayOnly=false,onChange}:Props){
  const [open,setOpen]=useState<Kind|null>(null);
  const root=useRef<HTMLDivElement>(null);
  const marketButton=useRef<HTMLButtonElement>(null), gradeButton=useRef<HTMLButtonElement>(null);
  const uid=useId();
  const marketIds:string[]=availableMarketIds(sources);
  const activeMarkets:string[]=selectionFor(value.markets,marketIds);
  const activeGrades:string[]=selectionFor(value.grades,gradeChoices);
  const canEstimate=activeMarkets.includes("snkrdunk");
  const changed=value.markets!==null||value.grades!==null||value.estimateSnkrdunkFee;
  useEffect(()=>{
    if(open===null)return;
    function outside(event:PointerEvent){
      if(event.target instanceof Node && !root.current?.contains(event.target))setOpen(null);
    }
    function escape(event:KeyboardEvent){
      if(event.key!=="Escape")return;
      const button=open==="markets"?marketButton.current:gradeButton.current;
      event.preventDefault();event.stopPropagation();
      setOpen(null);button?.focus();
    }
    document.addEventListener("pointerdown",outside);
    // Captured at the document: after "Clear all" focus can leave the menu, and the hub dialog then took the Escape and
    // closed (walkthrough 6, 2026-12-09). An open menu closes first; the next Escape closes the hub.
    document.addEventListener("keydown",escape,true);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",escape,true);};
  },[open]);

  function tick(kind:Kind,id:string){
    const options=kind==="markets"?marketIds:gradeChoices;
    const selection=toggleSelection(value[kind],id,options);
    update(kind,selection);
  }
  function update(kind:Kind,selection:string[]|null){
    const next={...value,[kind]:selection};
    if(kind==="markets" && !selectionFor(selection,marketIds).includes("snkrdunk"))next.estimateSnkrdunkFee=false;
    onChange(next);
  }
  function gradeOption(option:Grade){
    return <label className={s.choice} key={option.id}>
      <input type="checkbox" checked={activeGrades.includes(option.id)} onChange={()=>tick("grades",option.id)}/>
      {option.label}
    </label>;
  }

  return <div ref={root} className={s.filters} role="group" aria-label="Seller offer filters"
    onBlur={event=>{
      if(event.relatedTarget instanceof Node&&!event.currentTarget.contains(event.relatedTarget))setOpen(null);
    }}>
    {(["markets","grades"] as const).map(kind=>{
      const isMarkets=kind==="markets", active=isMarkets?activeMarkets:activeGrades;
      const options=isMarkets?marketIds:gradeChoices, label=isMarkets?"Marketplaces":"Grades";
      const panelId=uid+"-"+kind, triggerId=panelId+"-button", expanded=open===kind;
      return <div className={s.anchor} key={kind}>
        <button type="button" ref={isMarkets?marketButton:gradeButton} id={triggerId}
          className={s.trigger} aria-expanded={expanded} aria-controls={panelId}
          onClick={()=>setOpen(current=>current===kind?null:kind)}>
          {label} <span className={s.count}>{!isMarkets&&value.grades===null?"All":active.length}</span><ChevronDown size={15} aria-hidden="true"/>
        </button>
        {expanded&&<section className={s.panel} id={panelId} aria-labelledby={triggerId}>
          <div className={s.panelHead}><strong>{label}</strong>
            <button type="button" disabled={options.length===0} onClick={()=>update(kind,active.length===options.length?[]:null)}>
              {active.length===options.length?"Clear all":"Select all"}
            </button>
          </div>
          <div className={s.scroll}>
            {isMarkets?(markets as Market[]).map(market=>{
              const disabled=!marketIds.includes(market.id);
              return <div key={market.id}>
                <label className={s.choice}>
                  <input type="checkbox" checked={activeMarkets.includes(market.id)} disabled={disabled} onChange={()=>tick("markets",market.id)}/>
                  {market.label}{market.id==="ebay_us" && crossCardEbayOnly && <small className={s.unavailable}>Separate eBay search</small>}{disabled&&<small className={s.unavailable}>Unavailable</small>}
                </label>
                {market.id==="snkrdunk" && <label className={s.fee}>
                  <input type="checkbox" checked={canEstimate&&value.estimateSnkrdunkFee} disabled={!canEstimate}
                    onChange={event=>onChange({...value,estimateSnkrdunkFee:event.target.checked})}/>
                  <span>Include estimated purchase fee (3.5%)<small>For comparing item prices.</small></span>
                </label>}
              </div>;
            }):(groups as {name:string;choices:Grade[]}[]).map(group=>{
              const lower:string[]=lowerGradeIds(group);
              const numberSelected=lower.filter(id=>activeGrades.includes(id)).length;
              return <fieldset className={s.group} key={group.name}>
                <legend>{group.name}</legend>
                {group.choices.filter(option=>!lower.includes(option.id)).map(gradeOption)}
                {!!lower.length&&<>
                  <label className={s.choice}>
                    <input type="checkbox" checked={numberSelected===lower.length}
                      ref={input=>{if(input)input.indeterminate=numberSelected>0&&numberSelected<lower.length;}}
                      onChange={()=>update("grades",toggleGradeGroup(value.grades,lower))}/>
                    {group.name} 8 or less
                  </label>
                  <details><summary>Individual {group.name} grades 1–8</summary>
                    {group.choices.filter(option=>lower.includes(option.id)).map(gradeOption)}
                  </details>
                </>}
              </fieldset>;
            })}
          </div>
        </section>}
      </div>;
    })}
    {changed&&<button type="button" className={s.reset} onClick={()=>{onChange(defaultOfferFilters());setOpen(null);marketButton.current?.focus();}}>
      <RotateCcw size={14} aria-hidden="true"/>Reset
    </button>}
  </div>;
}
