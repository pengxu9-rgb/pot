"use client";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {Card} from "@/lib/pokemon/types";
import type {GradedIntent, ListingTurn} from "./GradedListingSearch";

const {productResults} = require("@/lib/pokemon/productResults.cjs");
export type Listing = {key:string; source:"ebay"|"shopify"; title:string; seller?:string; priceMinor:number; url:string; observedAt:string; photoUrls?:string[]};
export type Product = {key:string; card:Card|null; offers:Listing[]};
type ShopifyResult = {offers:{variantId:string; title:string; seller:string; priceMinor:number; url:string; photoUrls?:string[]}[]; observedAt:string};
type Read = {scope:string; status:"idle"|"loading"|"ready"|"failed"; result?:ShopifyResult};
const EBAY_FRESH_MS = 5 * 60_000, SETTLE_MS = 3000, BATCH = 30, MAX_TITLE = 300; // listingCards.cjs reads 30 titles of 300 characters

export const listingScope = (intent:GradedIntent) => JSON.stringify([intent.language,intent.grader,intent.grade,intent.currency,intent.priceMinor,intent.comparison]);

// The stores' listings for a search with no card named, read once for each search.
function useStoreListings(intent:GradedIntent, enabled:boolean) {
  const {language,grade,priceMinor,comparison} = intent, scope = listingScope(intent), limit = priceMinor + (comparison === "lte" ? 1 : 0);
  const [read,setRead] = useState<Read>({scope,status:"idle"});
  const active = useRef<AbortController|null>(null);
  const refresh = useCallback(async () => {
    if (!enabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setRead(current => ({scope,status:"loading",result:current.scope === scope ? current.result : undefined}));
    try {
      const result = await pokemonApi<ShopifyResult>("commerce/research",{platforms:["shopify"],shopify_graded_search:{language,grader:"PSA",grade,currency:"USD",maxPriceExclusiveMinor:limit}},controller.signal);
      if (!controller.signal.aborted) setRead({scope,status:"ready",result});
    } catch {
      if (!controller.signal.aborted) setRead(current => ({...current,scope,status:"failed"}));
    } finally {
      if (active.current === controller) active.current = null;
    }
  },[enabled,scope,language,grade,limit]);
  useEffect(() => { void refresh(); return () => { active.current?.abort(); active.current = null; }; },[refresh]);
  return {refresh, read:!enabled ? {scope,status:"ready"} as Read : read.scope === scope ? read : {scope,status:"loading"} as Read};
}

// Which card each listing is (listingCards.cjs), asked once a title. A title that could not be read counts as none, so its
// listing still shows, on its own.
function useListingCards(listings:Listing[], language:"ja"|"en") {
  const [cards,setCards] = useState(() => new Map<string,Card|null>());
  const asked = useRef(new Set<string>());
  // Another shop's listings arriving never stop the reading of the ones before.
  const life = useRef<AbortController|null>(null);
  useEffect(() => { const controller = new AbortController(); life.current = controller; asked.current = new Set(); setCards(new Map()); return () => controller.abort(); },[language]);
  const titles = [...new Set(listings.map(listing => listing.title))], key = JSON.stringify(titles);
  useEffect(() => {
    const controller = life.current, next = titles.filter(title => !asked.current.has(title));
    if (!controller || !next.length) return;
    next.forEach(title => asked.current.add(title));
    const settle = (found:[string,Card|null][]) => { if (!controller.signal.aborted) setCards(current => new Map([...current,...found])); };
    const read = async (batch:string[], again = true):Promise<void> => {
      try {
        const reply = await pokemonApi<{schema?:string;cards:(Card|null)[];unread:number[]}>("catalog/search",{listings:batch.map(title => title.slice(0,MAX_TITLE)),language},controller.signal);
        if (reply.schema !== "pot.listing-cards.v1" || !Array.isArray(reply.cards) || reply.cards.length !== batch.length) throw Error("unexpected reply");
        const later = new Set(again ? reply.unread : []);
        settle(batch.flatMap((title,i) => later.has(i) ? [] : [[title,reply.cards[i]] as [string,Card|null]]));
        if (later.size) await read(batch.filter((_,i) => later.has(i)),false);
      } catch { settle(batch.map(title => [title,null])); }
    };
    for (let i = 0; i < next.length; i += BATCH) void read(next.slice(i,i + BATCH));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,language]);
  return cards;
}

export default function useListingProducts(turn:ListingTurn, storesEnabled:boolean) {
  const {intent} = turn, scope = listingScope(intent) + turn.ebayOnly;
  const {read:stores,refresh} = useStoreListings(intent, storesEnabled && !turn.ebayOnly);
  // "Show more" adds a page to the ones before it. eBay's listings may be shown for five minutes.
  const [pages,setPages] = useState<{scope:string;results:Map<number,{offers:Listing[];observedAt:string}>}>({scope,results:new Map()});
  const [clock,setClock] = useState(() => Date.now());
  useEffect(() => {
    if (turn.status !== "done") return;
    const offers = turn.result.offers.map(offer => ({key:offer.url,source:"ebay" as const,title:offer.title,priceMinor:offer.priceMinor,url:offer.url,observedAt:turn.result.observedAt,photoUrls:offer.photoUrls}));
    setPages(current => ({scope,results:new Map([...(current.scope === scope ? current.results : []),[turn.offset,{offers,observedAt:turn.result.observedAt}]])}));
    setClock(Date.now());
  },[turn,scope]);
  const fresh = pages.scope === scope ? [...pages.results.values()].filter(page => Date.parse(page.observedAt) + EBAY_FRESH_MS > clock) : [];
  const ebay = fresh.flatMap(page => page.offers), ends = Math.min(...fresh.map(page => Date.parse(page.observedAt) + EBAY_FRESH_MS));
  useEffect(() => {
    if (!Number.isFinite(ends)) return;
    const look = () => setClock(Date.now()), timer = window.setTimeout(look,Math.max(0,ends - Date.now()));
    document.addEventListener("visibilitychange",look); // a sleeping tab's timer comes late
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange",look); };
  },[ends]);
  const listings:Listing[] = [...ebay,...(stores.result?.offers || []).map(offer => ({key:offer.variantId,source:"shopify" as const,title:offer.title,seller:offer.seller,priceMinor:offer.priceMinor,url:offer.url,observedAt:stores.result!.observedAt,photoUrls:offer.photoUrls}))];
  const cards = useListingCards(listings,intent.language);
  const {products,waiting} = useMemo(() => productResults(listings,(listing:Listing) => cards.get(listing.title)) as {products:Product[];waiting:number},
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(listings.map(listing => [listing.key,listing.priceMinor])),cards]);
  const loading = turn.status === "searching" || stores.status === "loading" || stores.status === "idle" || waiting > 0;
  // The first cards wait for the other shops a moment, so the grid doesn't move under a tap.
  const [settled,setSettled] = useState("");
  const some = products.length > 0;
  useEffect(() => {
    if (!some) return;
    if (!loading) { setSettled(scope); return; }
    const timer = window.setTimeout(() => setSettled(scope),SETTLE_MS);
    return () => window.clearTimeout(timer);
  },[some,loading,scope]);
  // The oldest read behind the prices shown.
  const checkedAt = listings.map(listing => listing.observedAt).sort((a,b) => Date.parse(a) - Date.parse(b))[0];
  return {products:settled === scope ? products : [], checkedAt, loading, storesFailed:stores.status === "failed", refreshStores:refresh};
}
