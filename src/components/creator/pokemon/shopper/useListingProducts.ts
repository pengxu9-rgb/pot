"use client";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {pokemonApi} from "../../pokemonClient";
import type {Card} from "@/lib/pokemon/types";
import type {GradedIntent, ListingTurn} from "./GradedListingSearch";

const {productResults} = require("@/lib/pokemon/productResults.cjs");
export type Listing = {key:string; source:"ebay"|"shopify"; title:string; seller?:string; priceMinor:number; url:string; observedAt:string; photoUrls?:string[]};
export type Product = {key:string; card:Card|null; offers:Listing[]; unread?:boolean};
type Page = {offers:Listing[]; observedAt:string; nextOffset:number|null};
type ShopifyResult = {offers:{variantId:string; title:string; seller:string; priceMinor:number; url:string; photoUrls?:string[]}[]; observedAt:string};
type Read = {scope:string; status:"idle"|"loading"|"ready"|"failed"; result?:ShopifyResult};
const FRESH_MS = 5 * 60_000, LOOKUP_MS = 12_000, SETTLE_MS = 3000, BATCH = 30, MAX_TITLE = 300; // listingCards.cjs reads 30 titles of 300 characters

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
      // By the shopper's own clock, which may be behind the shops'.
      if (!controller.signal.aborted) setRead({scope,status:"ready",result:{...result,observedAt:new Date(Math.min(Date.parse(result.observedAt),Date.now())).toISOString()}});
    } catch {
      if (!controller.signal.aborted) setRead(current => ({...current,scope,status:"failed"}));
    } finally {
      if (active.current === controller) active.current = null;
    }
  },[enabled,scope,language,grade,limit]);
  useEffect(() => { void refresh(); return () => { active.current?.abort(); active.current = null; }; },[refresh]);
  return {refresh, read:!enabled ? {scope,status:"ready"} as Read : read.scope === scope ? read : {scope,status:"loading"} as Read};
}

// Which card each listing is (listingCards.cjs), asked once a title: null for a title that names none, false for one that
// couldn't be looked up, which its listing says and the shopper can try again.
function useListingCards(listings:Listing[], language:"ja"|"en") {
  const [cards,setCards] = useState(() => new Map<string,Card|null|false>());
  const asked = useRef(new Set<string>());
  // Another shop's listings arriving never stop the reading of the ones before.
  const life = useRef<AbortController|null>(null);
  useEffect(() => { const controller = new AbortController(); life.current = controller; asked.current = new Set(); setCards(new Map()); return () => controller.abort(); },[language]);
  const ask = useCallback((titles:string[]) => {
    const controller = life.current;
    if (!controller) return;
    const settle = (found:[string,Card|null|false][]) => { if (!controller.signal.aborted) setCards(current => new Map([...current,...found.filter(([title]) => asked.current.has(title))])); };
    const read = async (batch:string[], again = true):Promise<void> => {
      // The server answers within eight seconds. A connection that never does must not hide every shop's listings.
      const reading = new AbortController(), stop = () => reading.abort(), timer = window.setTimeout(stop,LOOKUP_MS);
      controller.signal.addEventListener("abort",stop);
      try {
        const reply = await pokemonApi<{schema?:string;cards:(Card|null)[];unread:number[]}>("catalog/search",{listings:batch.map(title => title.slice(0,MAX_TITLE)),language},reading.signal);
        if (reply.schema !== "pot.listing-cards.v1" || !Array.isArray(reply.cards) || reply.cards.length !== batch.length || !Array.isArray(reply.unread)) throw Error("unexpected reply");
        const unread = new Set(reply.unread), later = again && unread.size < batch.length; // asked again at once only while the catalog answers
        const cardAt = (i:number):Card|null|false => unread.has(i) ? false : reply.cards[i]?.language === language ? reply.cards[i] : null;
        settle(batch.map((title,i):[string,Card|null|false] => [title,cardAt(i)]).filter(([,card]) => card !== false || !later));
        if (later && unread.size) await read(batch.filter((_,i) => unread.has(i)),false);
      } catch { settle(batch.map(title => [title,false])); }
      finally { window.clearTimeout(timer); controller.signal.removeEventListener("abort",stop); }
    };
    for (let i = 0; i < titles.length; i += BATCH) void read(titles.slice(i,i + BATCH));
  },[language]);
  const titles = [...new Set(listings.map(listing => listing.title))], key = JSON.stringify(titles);
  useEffect(() => {
    // The title of a listing that has left the page goes with it.
    const here = new Set(titles), gone = [...asked.current].filter(title => !here.has(title));
    if (gone.length) { gone.forEach(title => asked.current.delete(title)); setCards(current => new Map([...current].filter(([title]) => here.has(title)))); }
    const next = titles.filter(title => !asked.current.has(title));
    next.forEach(title => asked.current.add(title));
    ask(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,ask]);
  const unread = titles.filter(title => cards.get(title) === false);
  return {cards, unread:unread.length, readAgain:() => { setCards(current => new Map([...current].filter(([,card]) => card !== false))); ask(unread); }};
}

export default function useListingProducts(turn:ListingTurn, storesEnabled:boolean) {
  const {intent} = turn, scope = listingScope(intent) + turn.ebayOnly;
  const {read:stores,refresh} = useStoreListings(intent, storesEnabled && !turn.ebayOnly);
  // "Show more" adds a page to the ones before it. eBay's listings may be shown for five minutes.
  const [pages,setPages] = useState<{scope:string;results:Map<number,Page>}>({scope,results:new Map()});
  const [clock,setClock] = useState(() => Date.now());
  useEffect(() => {
    if (turn.status !== "done") return;
    const offers = turn.result.offers.map(offer => ({key:offer.url,source:"ebay" as const,title:offer.title,priceMinor:offer.priceMinor,url:offer.url,observedAt:turn.result.observedAt,photoUrls:offer.photoUrls}));
    setPages(current => ({scope,results:new Map([...(current.scope === scope ? current.results : []),[turn.offset,{offers,observedAt:turn.result.observedAt,nextOffset:turn.result.nextOffset}]])}));
    setClock(Date.now());
  },[turn,scope]);
  const ending = (page:{observedAt:string}) => Date.parse(page.observedAt) + FRESH_MS, held = pages.scope === scope ? [...pages.results] : [];
  const fresh = new Map(held.filter(([,page]) => ending(page) > clock)), dropped = held.length > fresh.size;
  const ebay = [...fresh.values()].flatMap(page => page.offers);
  // A shop's price stays, with the time it was read; after five minutes the shopper can have it read again. "None" is as old.
  const shopsEnd = stores.result ? ending(stores.result) : Infinity, shopsOld = shopsEnd <= clock;
  const ends = Math.min(...[...fresh.values()].map(ending),shopsOld ? Infinity : shopsEnd);
  // The first page not on screen: the one after the last, or one whose prices ran out.
  let next:number|null = 0;
  while (next !== null && fresh.has(next)) next = fresh.get(next)!.nextOffset;
  useEffect(() => {
    if (!Number.isFinite(ends)) return;
    // A timer may fire a moment early: the listings go by it, not by the clock.
    const timer = window.setTimeout(() => setClock(Math.max(Date.now(),ends)),Math.max(0,ends - Date.now()));
    const look = () => setClock(Date.now());
    document.addEventListener("visibilitychange",look); // a sleeping tab's timer comes late
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange",look); };
  },[ends]);
  // What ran out isn't kept behind the page either: only that it was here.
  const ranOut = held.some(([,page]) => page.offers.length > 0 && ending(page) <= clock);
  useEffect(() => {
    if (ranOut) setPages(current => ({scope:current.scope,results:new Map([...current.results].map(([offset,page]) => [offset,ending(page) <= clock ? {...page,offers:[]} : page]))}));
  },[ranOut,clock]);
  // The same question asked again, or eBay tried again: the shops' prices are read again where they are old.
  const renew = useCallback(() => { if (Date.now() >= shopsEnd) void refresh(); },[refresh,shopsEnd]), renewing = useRef(renew);
  renewing.current = renew;
  useEffect(() => { if (turn.offset === 0 && turn.status !== "expired") renewing.current(); },[turn]); // never by itself when prices run out
  // Before the prices are checked again: what ran out is forgotten, and the shops are asked again too.
  const forget = useCallback(() => {
    setPages(current => ({scope:current.scope,results:new Map([...current.results].filter(([,page]) => Date.parse(page.observedAt) + FRESH_MS > Date.now()))}));
    void refresh();
  },[refresh]);
  const listings:Listing[] = [...ebay,...(stores.result?.offers || []).map(offer => ({key:offer.variantId,source:"shopify" as const,title:offer.title,seller:offer.seller,priceMinor:offer.priceMinor,url:offer.url,observedAt:stores.result!.observedAt,photoUrls:offer.photoUrls}))];
  const {cards,unread,readAgain} = useListingCards(listings,intent.language);
  const {products,waiting} = useMemo(() => productResults(listings,(listing:Listing) => cards.get(listing.title)) as {products:Product[];waiting:number},
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(listings.map(listing => [listing.key,listing.priceMinor,listing.observedAt])),cards]);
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
  return {products:settled === scope ? products : [], checkedAt, loading, next, dropped, shopsOld, forget, renew, unread, readAgain, storesFailed:stores.status === "failed", refreshStores:refresh};
}
