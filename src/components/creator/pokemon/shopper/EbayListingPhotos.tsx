"use client";
import {useState} from "react";
import styles from "./PrivateWorkspace.module.css";

export default function EbayListingPhotos({offer}:{offer:{url:string;photoUrls?:string[]}}) {
  const [opened,setOpened] = useState(false);
  const [failed,setFailed] = useState<string[]>([]);
  const photos = offer.photoUrls ?? [];
  return <details className={styles.listingPhotos} onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary>Listing photos</summary>
    {opened && <>
      {photos.filter(url=>!failed.includes(url)).map((url,index)=>
        <img key={url} src={url} alt={`eBay listing photo ${index+1}`} referrerPolicy="no-referrer"
          onError={()=>setFailed(previous=>previous.includes(url)?previous:[...previous,url])}/>)}
      {photos.length > failed.length && <small>Photo from this eBay listing. Check the card and slab against the seller’s description.</small>}
      <a href={offer.url} target="_blank" rel="noopener noreferrer">View photos on eBay ↗</a>
    </>}
  </details>;
}
