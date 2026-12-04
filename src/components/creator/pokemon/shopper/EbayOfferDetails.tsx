"use client";
import {useState, type ReactNode} from "react";
import EbayListingPhotos from "./EbayListingPhotos";
import styles from "./PrivateWorkspace.module.css";

const {gradeClaim}=require("@/lib/pokemon/shopifyCatalog.cjs");
const dollars=new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});

export default function EbayOfferDetails({offer,description,onFindPrinting,matchReason,summaryNote,referenceArtwork,featured=false}:{
  offer:{title:string;url:string;photoUrls?:string[];priceMinor?:number};
  description?:string;
  onFindPrinting?:()=>void;
  matchReason?:string;
  summaryNote?:string;
  referenceArtwork?:ReactNode;
  featured?:boolean;
}) {
  const [open,setOpen]=useState(false);
  const [failedPhoto,setFailedPhoto]=useState("");
  const image=offer.photoUrls?.[0];
  const photo=image&&image!==failedPhoto?image:null;
  const grade=gradeClaim(offer.title.replace(/\b(PSA|BGS|CGC|ARS)[ -]+(?:graded[ -]+)?(?:gem[ -]?(?:mint|mt)|mint)[ -]+/giu,"$1 "));
  const gradeContext=grade.kind==="slab"?`${grade.company} ${grade.value} · seller claim`:grade.review_required?"Grade claim needs checking":"Grade not confirmed";
  const link=<a href={offer.url} target="_blank" rel="noopener noreferrer">{featured?"View listing ↗":"Original eBay listing ↗"}</a>;
  const details=<details className={styles.offerDetails} open={open} onToggle={event=>{if(event.target===event.currentTarget)setOpen(event.currentTarget.open);}}>
    <summary>{offer.title}</summary>
    {matchReason&&<p>{matchReason}</p>}
    <p>{gradeContext}{grade.kind==="slab"&&" · Certificate unchecked"}</p>
    {description&&<p>{description}</p>}
    <p>eBay US · Seller asking price. Shipping and tax are separate.</p>
    {onFindPrinting&&<button type="button" className={styles.tool} onClick={onFindPrinting}>Compare sellers for a catalog printing</button>}
    {open&&<EbayListingPhotos offer={offer}/>}
    {featured?<a href={offer.url} target="_blank" rel="noopener noreferrer">Original eBay listing ↗</a>:link}
  </details>;
  if(!featured)return details;
  return <div className={styles.ebayCard}>
    <div className={styles.ebayCardImage}>
      {photo?<button type="button" aria-label="Review eBay listing and photos" aria-expanded={open} onClick={()=>setOpen(current=>!current)}>
        <img src={photo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={()=>setFailedPhoto(photo)}/>
      </button>:referenceArtwork?<div className={styles.ebayReferenceFrame}>{referenceArtwork}</div>:<span>Image unavailable</span>}
      <span className={styles.ebayCardSource}>eBay US{photo?" · Listing photo":referenceArtwork?" · Card reference":""}</span>
    </div>
    {details}
    <small>{gradeContext}</small>
    {summaryNote&&<small>{summaryNote}</small>}
    {offer.priceMinor!==undefined&&<p className={styles.ebayCardPrice}><strong>{dollars.format(offer.priceMinor/100)}</strong> USD</p>}
    {link}
  </div>;
}
