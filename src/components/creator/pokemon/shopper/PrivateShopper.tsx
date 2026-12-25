"use client";
import {useState,type ComponentProps,type ReactNode} from "react";
import type {Offer} from "@/lib/pokemon/commerceTypes";
import ShopperOfferFilters,{type ShopperOfferFilterValue} from "./ShopperOfferFilters";
const {defaultOfferFilters,matchesOfferFilters,gradeChoices,singlePsaGrade}=require("@/lib/pokemon/shopperOfferFilters.cjs");
import MobileAgent from "./MobileAgent";
import {PrintingEbayOffers,type EbayListings} from "./EbayInvitePanel";
import type {Card} from "@/lib/pokemon/types";
import PrivateWorkspace from "./PrivateWorkspace";
import {PartnerHandoffProvider} from "./PartnerHandoff";

type Props=Omit<ComponentProps<typeof MobileAgent>,"Workspace"|"listingFilters"> & {partnerOrigin?:string|null};

export default function PrivateShopper({partnerOrigin,...props}:Props) {
  const [choices,setChoices]=useState<ShopperOfferFilterValue>(defaultOfferFilters);
  const sources=props.readOnlyOffers ? (props.readOnlySources || ["snkrdunk"]) :
    props.browsingBeta ? [] : ["snkrdunk","mercari","ebay_us"];
  const enabled=[...new Set([...sources,...(props.shopifyEnabled?["shopify"]:[])])];
  const crossCardEbayOnly=!!props.ebayInviteOffersAvailable && !enabled.some(id=>id==="ebay_us" || id==="ebay");
  const marketChoices=crossCardEbayOnly ? [...enabled,"ebay_us"] : enabled;
  const independentGrade=singlePsaGrade(choices.grades);
  const independentEbay=crossCardEbayOnly && (choices.markets===null || choices.markets.includes("ebay_us")) && independentGrade!==null;
  const listingFilters={
    marketSources:enabled.filter(id=>choices.markets===null || choices.markets.includes(id==="ebay"?"ebay_us":id)),
    allowsGrade:(grade:string)=>choices.grades===null || choices.grades.includes("PSA:"+grade),
    controls:<ShopperOfferFilters value={choices} onChange={setChoices} sources={marketChoices} crossCardEbayOnly={crossCardEbayOnly}/>,
    matches:(offer:Offer)=>matchesOfferFilters(offer,choices,marketChoices),
    customized:choices.markets!==null||choices.grades!==null,
    customGrade:choices.grades!==null,
    // A filter of exactly one PSA grade is still a graded search (walkthrough 6, 2026-12-09: PSA 10 alone re-read
    // Shopify with no grade, and only raw copies came back).
    researchGrade:independentGrade||"",
    showAll:()=>setChoices(defaultOfferFilters()),
    anyGrade:()=>setChoices(current=>current.grades===null?current:{...current,grades:null}),
    selectPsaGrade:(grade:string)=>{
      const id="PSA:"+grade;
      if(!gradeChoices.includes(id))return false;
      setChoices(current=>({...current,grades:[id]}));
      return true;
    },
    printingEbayOffers:independentEbay?(card:Card,grade:string,referenceArtwork?:ReactNode,comparisonSlot?:HTMLElement|null,onListings?:(results:EbayListings|null)=>void,othersShown?:boolean)=><PrintingEbayOffers card={card} grade={independentGrade||grade} standalonePage={props.ebayStandalonePage} referenceArtwork={referenceArtwork} comparisonSlot={comparisonSlot} autoSearch={!!props.cardHub} onListings={onListings} othersShown={othersShown}/>:undefined,
    allowsEbayGrade:(grade:string)=>(choices.markets===null || choices.markets.includes("ebay_us")) && (choices.grades===null || choices.grades.includes("PSA:"+grade)),
    showFee:choices.estimateSnkrdunkFee,
    showShopify:choices.markets===null||choices.markets.includes("shopify"),
  };
  const shopper=<MobileAgent {...props} Workspace={PrivateWorkspace} listingFilters={listingFilters}/>;
  return partnerOrigin && props.bnsSandboxOrders && props.orderPartition
    ? <PartnerHandoffProvider key={props.orderPartition+partnerOrigin} origin={partnerOrigin} partition={props.orderPartition}>{shopper}</PartnerHandoffProvider>
    : shopper;
}
