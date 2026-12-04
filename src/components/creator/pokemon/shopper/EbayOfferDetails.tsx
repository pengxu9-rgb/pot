"use client";
import {useState} from "react";
import EbayListingPhotos from "./EbayListingPhotos";
import styles from "./PrivateWorkspace.module.css";

export default function EbayOfferDetails({offer,description,onFindPrinting}:{onFindPrinting?:()=>void;offer:{title:string;url:string;photoUrls?:string[]};description?:string}) {
  const [open,setOpen]=useState(false);
  return <details className={styles.offerDetails} onToggle={event=>{if(event.target===event.currentTarget)setOpen(event.currentTarget.open);}}>
    <summary>{offer.title}</summary>
    {description && <p>{description}</p>}
    <p>eBay US · Seller asking price. Shipping and tax are separate.</p>
    {onFindPrinting&&<button type="button" className={styles.tool} onClick={onFindPrinting}>Compare sellers for a catalog printing</button>}
    {open && <EbayListingPhotos offer={offer}/>}
    <a href={offer.url} target="_blank" rel="noopener noreferrer">Original eBay listing ↗</a>
  </details>;
}
