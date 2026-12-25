"use client";
import {useEffect,useRef,useState} from "react";
import {useSearchParams} from "next/navigation";
import {pokemonApi as api} from "../../pokemonClient";
import useCommerceFlow from "../live/useCommerceFlow";
import useShopifyCatalog from "./useShopifyCatalog";
const {requestedGrade:requestedGradeFor}=require("@/lib/pokemon/shopperOfferFilters.cjs");
import useSoldReference from "./useSoldReference";
import useConversationCommerce,{type Said} from "../live/useConversationCommerce";
import type {CommerceTransport,Offer} from "@/lib/pokemon/commerceTypes";
import type {Card,Conversation,ConversationSummary,Bookmark,CollectorAction} from "@/lib/pokemon/types";
const shared=require("@/lib/pokemon/mobileAgent.cjs");
const requestRecord=require("@/lib/pokemon/shopperRequest.cjs");
const localTurns=require("@/lib/pokemon/localTurn.cjs");
const {languageAfterRefresh}=require("@/lib/pokemon/replyLanguage.cjs");
const {variantLabel}=require("@/lib/pokemon/variantLabel.cjs");
const {changeBookmark}=require("@/lib/pokemon/bookmarkChange.cjs");
const {preferencePatch}=require("@/lib/pokemon/bnsChatState.cjs");
const {cardFromHash}=require("@/lib/pokemon/backSteps.cjs") as {cardFromHash:(hash?:string)=>string};
const ROOT="/creator/pokemon-collector/shopper";
const SETTLING="The previous check is still settling on the server. This chat updates when it finishes, or refresh it.";
// Nobody is waiting for it any more: the page offers to look again.
const UNKNOWN_END="Pot couldn’t find out whether your last check has finished.";
// The usage-limit check can lose a race with this page's own parallel reads.
// One delayed retry of the same reads; nothing is substituted and no write is
// replayed. Each attempt costs quota, so state_* codes stay with readRetry and
// the generic Retry-After (60 s) is not honoured: contention clears in seconds.
const BOOT_RETRY="beta_limit_unavailable",BOOT_ATTEMPTS=2,BOOT_BACKOFF_MS=1500;
import type {GradedIntent} from "./GradedListingSearch";
type Sheet="offers"|"compare"|"preferences"|"saved"|"history"|"handoff"|"psa"|"certificate-evidence"|null;
type Found={cards:Card[];total?:number;read?:boolean;checked?:boolean;searched?:string}; // liveCatalog.cjs search
export type CatalogDraft={text:string;cards:Card[];product_urls:string[];grade:string;catalogOnly?:boolean;total?:number;relaxed?:string;first?:CatalogDraft};
const readQuotePreview=(payload:unknown,signal:AbortSignal)=>api<import("./DeliveredPricePreview").DeliveredPreview>("commerce/quote-preview",payload,signal);
export default function useMobileAgent({selectedMarketSources,customGradeFilter,marketReadPreview=false,browsingBeta=false,readOnlyOffers=false,readOnlySources=["snkrdunk"],shopifyEnabled=false,shopifyBuyingEnabled=false,soldReferenceEnabled=false,manualMercariHandoff=false,bnsSandboxPreview=false}:{selectedMarketSources?:string[];customGradeFilter?:{selectPsaGrade:(grade:string)=>boolean;researchGrade?:string};marketReadPreview?:boolean;browsingBeta?:boolean;readOnlyOffers?:boolean;readOnlySources?:string[];shopifyEnabled?:boolean;shopifyBuyingEnabled?:boolean;soldReferenceEnabled?:boolean;manualMercariHandoff?:boolean;bnsSandboxPreview?:boolean}={}){
  const params=useSearchParams(),desired=params.get("conversation");
  const [transportPending,setTransportPending]=useState(false),[psaPending,setPsaPending]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState(""),[pending,setPending]=useState(""),[thread,setThread]=useState<Conversation|null>(null),
    [history,setHistory]=useState<ConversationSummary[]>([]),[bookmarks,setBookmarks]=useState<Bookmark[]>([]),[bookmarksLoaded,setBookmarksLoaded]=useState(false),[bookmarkUnverified,setBookmarkUnverified]=useState(false),
    [draft,setDraft]=useState<CatalogDraft|null>(null),[card,setCard]=useState<Card|null>(null),[sheet,setSheet]=useState<Sheet>(null),[restoredResearchAnchor,setRestoredResearchAnchor]=useState(false),[certificate,setCertificate]=useState(""),[certificateOfferId,setCertificateOfferId]=useState(""),
    [certificateEvidenceOffer,setCertificateEvidenceOffer]=useState<Offer|null>(null),[budget,setBudget]=useState<number|null>(null),[boot,setBoot]=useState(0),[budgetCurrency,setBudgetCurrency]=useState<string|null>(null),[gradePreference,setGradePreference]=useState(""),[compareIds,setCompareIds]=useState<string[]>([]),[notice,setNotice]=useState(""),
    // A request Pot cannot do yet, and its answer: shown as a pair of chat lines until the next message. Not saved.
    [localTurn,setLocalTurn]=useState<{asked:string;answer:string;lang:string}|null>(null),
    // The message being sent, shown until the chat records it (live walkthrough 2026-12-08: nothing showed while Pot thought).
    [sending,setSending]=useState<{text:string;after:number}|null>(null),
    [watchIntent,setWatchIntent]=useState<{cardId:string;add:boolean}|null>(null);
  const generation=useRef(0),refreshRead=useRef(0),flight=useRef<AbortController|null>(null),running=useRef(false),savedGradeSeen=useRef(""),lastLanguage=useRef("unknown"),researchUrlContext=useRef<{cardId:string;urls:string[]}|null>(null),threadRef=useRef(thread);threadRef.current=thread;
  const transportRunning=useRef(false),madeHere=useRef<string|null>(null); // the chat this page made last (useShopifyChoice)
  // Questions the page answered itself from the catalog search. What they asked for (grade, price limit, card language,
  // printing words) holds on the page, and the next question, note, action or seller check carries them into the chat
  // (`lookups`, conversations.cjs). A chat is made by the first of those, never for this alone. The chat says which it has
  // read (lookups_read), so one whose save was stopped or whose reply was lost is neither lost nor read twice.
  const asked=useRef<Said[]>([]);
  const unsaved=(value:Conversation|null=threadRef.current)=>asked.current.filter(row=>!value?.lookups_read?.includes(row.id));
  const saidBefore=()=>{const lookups=unsaved();return lookups.length?{lookups}:{};};
  function requestOf(value:Conversation|null=threadRef.current){
    const savedGrade=requestRecord.savedPsaGrade(value?.workspace?.result?.preferences);
    return unsaved(value).reduce((request,row)=>requestRecord.foldShopperRequest(request,row.text,{savedGrade,fresh:true}),requestRecord.currentShopperRequest(value?.shopper_request));
  }
  function hear(text:string){
    const before=JSON.stringify(requestOf()),rows=asked.current;asked.current=[...unsaved(),{id:crypto.randomUUID(),text}].slice(-10);
    if(JSON.stringify(requestOf())===before)asked.current=rows;else setTypedBudget(requestOf().budget??null);
  }
  const transport=useConversationCommerce(thread,adopt,(made?:string)=>{if(made&&!threadRef.current)adopt({...emptyThread(),id:made});setReady(false);},busy=>{transportRunning.current=busy;setTransportPending(busy);},readOnlyOffers&&bnsSandboxPreview,marketReadPreview,()=>unsaved());
  const [gradedOfferSearch,setGradedOfferSearch]=useState<{cardId:string;intent:GradedIntent}|null>(null);
  const [requestedMarkets,setRequestedMarkets]=useState<{cardId:string;sources:string[]}|null>(null);
  const enabledPrimary=readOnlyOffers?readOnlySources:["mercari","snkrdunk","ebay"];
  const selected=(id:string)=>selectedMarketSources===undefined || selectedMarketSources.some(source=>(source==="ebay"?"ebay_us":source)===(id==="ebay"?"ebay_us":id));
  const primaryMarkets=enabledPrimary.filter(selected);
  const checkShopify=shopifyEnabled && selected("shopify");
  const selectedSources=[...primaryMarkets.map(id=>id==="ebay"?"ebay_us":id),...(checkShopify?["shopify"]:[])];
  const ebayBrowseOnly=browsingBeta&&readOnlyOffers&&readOnlySources.length===1&&readOnlySources[0]==="ebay_us";
  // Seller listings are off when only the catalog can be browsed: answers must not point at them.
  const listings=!(browsingBeta&&!readOnlyOffers);
  // What the answers may point at: Recent sales and Buying options show only where they are enabled.
  const answerFlags={listings,sold:soldReferenceEnabled,buyingOptions:shopifyBuyingEnabled&&shopifyEnabled,
    testQuotes:bnsSandboxPreview&&readOnlyOffers&&primaryMarkets.some(id=>id==="snkrdunk"||id==="mercari")};
  const flow=useCommerceFlow({transport:ebayBrowseOnly?api:transport,canStart:()=>canAct(),manualMercariHandoff,bnsSandboxPreview});
  const shopify=useShopifyCatalog({enabled:shopifyEnabled});
  const soldReference=useSoldReference({enabled:soldReferenceEnabled});
  useEffect(()=>{if(sheet!=="compare")shopify.release("closed");},[sheet,shopify.release]);
  // made: the page's first question or check has just made this chat. The destination on screen is what that asks for.
  function hydrate(value:Conversation,syncGrade=false,made=false){
    const grade=shared.nativePsaGrade(value.workspace?.result?.preferences);
    // Empty conversation adoption during the first research must preserve its explicit grade.
    // When the saved grade changes (or on a sync), the grade on screen becomes the chat's grade again.
    if(syncGrade||grade!==savedGradeSeen.current)flow.setGrade(shopGrade(value));savedGradeSeen.current=grade;
    const p=value.workspace?.result?.preferences;if(!p){setBudget(null);setBudgetCurrency(null);setGradePreference("");if(!made){flow.setCountry("HK");flow.setRegion("");}return;}
    const stored=shared.savedBudget(p);setBudget(stored.budget);setBudgetCurrency(stored.currency);setGradePreference(p.grade_company&&p.grade_value?`${p.grade_company} ${p.grade_value}`:"");
    if(p.destination)flow.setCountry(p.destination);
  }
  function adopt(value:Conversation,syncGrade=false){
    const old=threadRef.current;if(!old)madeHere.current=value.id;
    if(lastLanguage.current!=="unknown")
      lastLanguage.current=languageAfterRefresh(lastLanguage.current,old?.messages,value.messages);
    threadRef.current=value;setThread(value);transport.sync?.(value);
    if(syncGrade||old?.id!==value.id||old?.workspace?.version!==value.workspace?.version)hydrate(value,syncGrade,!old);
    // The chat's own price limit is the one the server read from the shopper's words and keeps with the chat
    // (shopperRequest.cjs): after every turn, on another chat and after a reload alike.
    setTypedBudget(requestOf(value).budget??null);
    // A chat with nothing said in it yet is not in the history, as in the server's own list.
    for(const load of heard.current)load.add(value.id);
    setHistory(prev=>[...(value.messages.length?[{id:value.id,title:value.title,updatedAt:value.updatedAt,expiresAt:value.expiresAt}]:[]),...prev.filter(h=>h.id!==value.id)].sort((a,b)=>b.updatedAt-a.updatedAt));
    // The reply is already loaded. Updating its address must not request a new
    // server-rendered page (private proxies do not relay Next's Flight headers).
    // Next's native-history wrapper keeps useSearchParams in sync without a fetch.
    // The page on screen stays the same: a chat made from the Watchlist keeps #watchlist. A card's #part is written by
    // the page itself (backSteps.cjs): the router writes this address a moment later, when the card may have been left.
    if(desired!==value.id&&typeof window!=="undefined")window.history.replaceState(null,"",ROOT+"?conversation="+encodeURIComponent(value.id)+(cardFromHash(window.location?.hash)?"":window.location?.hash||""));
  }
  // The shopper's line and Pot's answer, written in the shopper's language (replyLanguage.cjs); a message with no sign
  // of a language ("好", "PSA 9") keeps the chat's.
  const languageOf=(text:string)=>{
    const previous=lastLanguage.current==="unknown"?shared.chatLanguage(threadRef.current?.messages):lastLanguage.current;
    const lang=shared.messageLanguage(text,previous);
    return lang==="unknown"?previous:lang;
  };
  const said=(asked:string,answer:string)=>{const lang=languageOf(asked);return {asked,answer:shared.localize(answer,lang),lang};};
  // The grade the server read from the shopper's words and keeps with the chat (shopper_request): null when none was
  // typed in this chat (saved preferences apply), "" when the shopper withdrew it. Read as shopGrade reads it.
  function chatGrade(value:Conversation|null=threadRef.current):string|null{return requestOf(value).grade;}
  // The grade this chat shops at (shopperRequest.cjs chatGrade): the one place it is chosen.
  function shopGrade(value:Conversation|null=threadRef.current):string{return requestRecord.chatGrade(requestOf(value),value?.workspace?.result?.preferences);}
  // A turn the page answers itself (a grade change, "which one is the alt art?", a request Pot cannot do) is kept in the
  // chat with its answer, so it is there after a reload and its grade is the chat's (localTurn.cjs). Should that fail,
  // the answer still shows beside the message, marked as not saved.
  // The card and seller listings on screen stay, as they did for these answers before.
  async function noteTurn(kind:string,text:string,answer:string):Promise<boolean>{
    let kept=false,shown=true;
    if(canAct())setSending({text,after:threadRef.current?.messages.length??0});
    try{await task("agent",async(signal,current)=>{
      kept=await keepNote({type:"note",kind,text,answer},signal,current);shown=current();
    });}finally{setSending(null);}
    // Words naming eBay set the chat's grade and limit, but are not kept in it (localTurn.cjs): they show beside the
    // message, unsaved, as before.
    if(kept&&!(localTurns.keepsText(text)&&localTurns.keepsText(answer)))kept=false;
    if(!kept&&shown)setLocalTurn(said(text,answer));
    return kept;
  }
  // A chat the server doesn't have yet. Its first question or note makes it, under this id and in the same save: an empty
  // chat made first cost 2.6 to 5 seconds before any work began (live 2026-12-24).
  function emptyThread():Conversation{const time=Date.now();return {id:crypto.randomUUID(),version:0,title:"New chat",createdAt:time,updatedAt:time,expiresAt:time+86400000,messages:[],busy:false,workspace:null,requiresRestart:false,target:null} as Conversation;}
  const neverMade=(value:Conversation|null,e:unknown)=>value?.version===0&&!value.messages.length&&(e as {code?:string})?.code==="chat_not_found";
  // Sends a note to the chat (which it makes when there is none). Another tab's newer write is read and the note sent once
  // more; any other failure re-reads the chat so the next turn starts from its real version.
  async function keepNote(action:CollectorAction,signal:AbortSignal,current:()=>boolean):Promise<boolean>{
    for(let attempt=0;attempt<2;attempt++){
      try{
        const active=threadRef.current??emptyThread(),made=active!==threadRef.current;
        const value=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-action",{id:active.id,version:active.version,action,...saidBefore(),...(made?{create:true}:{})},s),signal});
        if(!current())return false;
        adopt(value);return true;
      }catch(e){
        if(!current())return false;
        const id=threadRef.current?.id;
        if(id){try{const latest=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-get",{id},s),signal,deadlineMs:5000});if(!current())return false;adopt(latest);}catch{return false;}}
        if((e as {code?:string})?.code!=="chat_version_conflict")return false;
      }
    }
    return false;
  }
  // A price limit typed in a card question ("… PSA 9 under $1500", "under ¥50,000") is kept for this chat and is newer
  // than the saved budget (walkthroughs 7 and 10). The server reads it and keeps it with the chat (shopper_request);
  // applying preferences or a new chat clears it with the typed grade.
  const [typedBudget,setTypedBudget]=useState<{minor:number;currency:string}|null>(null);
  function clearCurrent(){setRequestedMarkets(null);setGradedOfferSearch(null);setNotice("");setLocalTurn(null);setRestoredResearchAnchor(false);setCertificateEvidenceOffer(null);shopify.reset();soldReference.reset();flow.reset();researchUrlContext.current=null;setCard(null);setDraft(null);setCertificate("");setCertificateOfferId("");setSheet(null);setCompareIds([]);}
  useEffect(()=>{
    // Native address updates may be batched. An older echo must not open a chat we already left.
    if(typeof window!=="undefined"&&window.location&&new URLSearchParams(window.location.search).get("conversation")!==desired)return;
    if(desired?threadRef.current?.id===desired:ready&&!threadRef.current)return;
    const c=new AbortController(),mine=++generation.current;flight.current?.abort();flight.current=c;running.current=true;asked.current=[];choice.current=null;
    setReady(false);setPending("");setError("");setThread(null);threadRef.current=null;clearCurrent();savedGradeSeen.current="";lastLanguage.current="unknown";setTypedBudget(null);flow.setGrade("");
    let listed=false;
    void(async()=>{
      try{for(let attempt=0;;attempt++){
        // A failed attempt aborts its sibling reads so they stop contending for quota.
        const step=new AbortController(),stop=()=>step.abort();c.signal.addEventListener("abort",stop,{once:true});
        try{
          if(!signedIn.current){const session=await api<{synthetic_demo?:boolean}>("bootstrap",{},step.signal);if(session.synthetic_demo)throw Error("This route requires a connected catalog session.");signedIn.current=true;}
          if(mine!==generation.current||c.signal.aborted)return;
          // The saved cards and the chat list never stand in front of the page: the message box waited a second for them,
          // and a chat that had arrived stayed hidden (live 2026-12-24). The chat is asked for first, as the server
          // answers it only after the reads ahead of it.
          let current:Conversation|null=null,chatless=false;
          try{if(desired)current=await api<Conversation>("chat-get",{id:desired},step.signal);}
          // A shared link or an old bookmark to a card names a chat this account can't read: the card opens without it.
          catch(e){if((e as {code?:string})?.code!=="chat_not_found"||typeof window==="undefined"||!cardFromHash(window.location?.hash))throw e;chatless=true;}
          finally{if(!listed&&!c.signal.aborted){listed=true;void loadLists();}}
          if(mine!==generation.current||c.signal.aborted)return;
          setThread(current);threadRef.current=current;if(current){hydrate(current,true);setTypedBudget(current.shopper_request?.budget??null);}else{setBudget(null);setBudgetCurrency(null);setGradePreference("");flow.setCountry("HK");flow.setRegion("");}if(current&&(!browsingBeta||readOnlyOffers)){
            const resume=shared.researchResumeContext(current);
            if(resume){
              try{
                const fresh=await api<{card:Card;set?:{name?:string|null}|null}>("catalog/card",{card_id:resume.cardId},step.signal);
                if(mine!==generation.current||c.signal.aborted)return;
                if(fresh.card?.card_id!==resume.cardId)throw Error("printing_mismatch");
                // The catalog's card record may leave out display fields the chat's own card had (the set name showed as
                // "SWSH7" after a reload, walkthrough 9): the shown card fills only what the record leaves out.
                const shown=current.messages.flatMap(m=>m.cards||[]).find(x=>x.card_id===resume.cardId);
                const read=!fresh.card.set_name&&fresh.set?.name?{...fresh.card,set_name:fresh.set.name}:fresh.card;
                setCard(shown?{...shown,...Object.fromEntries(Object.entries(read).filter(([,v])=>v!==undefined&&v!==null&&v!==""))} as Card:read);flow.setGrade(resume.grade);setRestoredResearchAnchor(true);
              }catch{if(mine===generation.current&&!c.signal.aborted)setError("The previous printing could not be restored from the current catalog. Use Research again to retry; previous listings remain cleared.");}
            }
          }
          if(mine!==generation.current||c.signal.aborted)return;
          setReady(true);if(chatless)window.history.replaceState(null,"",ROOT+window.location.hash);return;
        }catch(e){
          step.abort();
          if(attempt+1>=BOOT_ATTEMPTS||(e as {code?:string})?.code!==BOOT_RETRY||mine!==generation.current||c.signal.aborted)throw e;
          await new Promise(resolve=>setTimeout(resolve,BOOT_BACKOFF_MS));if(mine!==generation.current||c.signal.aborted)return;
        }finally{c.signal.removeEventListener("abort",stop);}
      }}catch(e){if(mine===generation.current&&!c.signal.aborted)setError(e instanceof Error?e.message:"This session is unavailable.");}
      finally{if(mine===generation.current)running.current=false;}
    // A self-authored URL update may arrive after the next turn has started.
    // Cancel this bootstrap only; actual navigation aborts the current turn at
    // the start of this effect, and unmount has its own global cancellation.
    })();return()=>{c.abort();};
  // Adopting an already-loaded conversation keeps the current check mounted.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[desired,boot]);
  // signedIn: once per page; another chat opened in it needs no second sign-in. saves: how many cards were saved here.
  const signedIn=useRef(false),listsMissing=useRef(false),left=useRef(false),saves=useRef(0),heard=useRef(new Set<Set<string>>());
  async function loadLists(){
    const before=saves.current,own=new Set<string>();listsMissing.current=false;heard.current.add(own);
    // A failed attempt aborts its sibling read so they stop contending for quota.
    try{for(let attempt=0;;attempt++){const step=new AbortController();try{
      const [saved,chats]=await Promise.all([api<Bookmark[]>("bookmark-list",{},step.signal),api<ConversationSummary[]>("chat-list",{},step.signal)]);
      if(left.current)return;
      // A card saved or a chat answered on this page meanwhile is newer than these lists.
      if(saves.current===before){setBookmarks(saved);setBookmarkUnverified(false);}
      setBookmarksLoaded(true);setHistory(prev=>{const here=prev.filter(h=>own.has(h.id));return [...here,...chats.filter(row=>!here.some(h=>h.id===row.id))].sort((a,b)=>b.updatedAt-a.updatedAt);});
      return;
    }catch(e){step.abort();if(attempt+1>=BOOT_ATTEMPTS||(e as {code?:string})?.code!==BOOT_RETRY||left.current)throw e;await new Promise(resolve=>setTimeout(resolve,BOOT_BACKOFF_MS));}}}
    catch(e){listsMissing.current=true;if(!left.current)setError(e instanceof Error?e.message:"Your saved cards and chats could not be loaded.");}
    finally{heard.current.delete(own);}
  }
  useEffect(()=>{left.current=false;return()=>{left.current=true;};},[]);
  useEffect(()=>()=>{generation.current++;flight.current?.abort();},[]);
  useEffect(()=>{setCertificate("");setCertificateOfferId("");if(sheet==="psa"||sheet==="certificate-evidence")setSheet(null);setCertificateEvidenceOffer(null);},[flow.bindingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // A busy conversation with nothing running here is a check still finishing on the server (after Stop, or after
  // the page reloaded mid-check). Wait for it in the background and clear the stale "settling" state when it lands.
  useEffect(()=>{
    const active=thread;if(!active?.busy||pending||running.current||transportRunning.current)return;
    const mine=generation.current;let stopped=false;
    const isCurrent=()=>!stopped&&mine===generation.current&&threadRef.current?.id===active.id&&!running.current&&!transportRunning.current;
    void shared.settleConversation({read:()=>api<Conversation>("chat-get",{id:active.id}),isCurrent,
      sleep:(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))}).then((value:Conversation|null)=>{
      if(!isCurrent())return;
      // Not known to be over: the page says so, and can be asked to look again.
      if(!value){setError(UNKNOWN_END);return;}
      adopt(value);setReady(true);setError(shared.clearSettling);flow.clearStoppedError();
    });
    return()=>{stopped=true;};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // transportPending: a request that outlasts the stop would otherwise leave nobody waiting for the server.
  },[thread?.id,thread?.busy,pending,transportPending]);
  function canAct(){return shared.mutationReady({ready,pending:running.current||flow.running.current||shopify.running.current||psaPending||transportRunning.current,conversationBusy:threadRef.current?.busy,bookmarkUnverified});}
  async function task(kind:string,work:(signal:AbortSignal,current:()=>boolean)=>Promise<void>){
    if(!canAct())return;
    running.current=true;const c=new AbortController(),mine=++generation.current;flight.current=c;setPending(kind);setError("");
    if(listsMissing.current)void loadLists(); // its message has just gone: read them again rather than say "Reading…" for good
    const current=()=>mine===generation.current&&!c.signal.aborted;
    try{
      await work(c.signal,current);
    }catch(e){if(current())setError(e instanceof Error?e.message:"This request could not finish.");}
    finally{if(mine===generation.current){running.current=false;setPending("");}}
  }
  async function refreshConversation(){
    // A first load that takes too long is begun again, also once its chat has come.
    if(running.current){if(!ready&&!pending){threadRef.current=null;setThread(null);setBoot(n=>n+1);}return;}
    if(listsMissing.current||bookmarkUnverified)void loadLists();
    const active=threadRef.current,mine=generation.current;
    // Without a conversation there is nothing to re-read: load the session again.
    if(!active){if(ready)setError("");else setBoot(n=>n+1);return;}
    // Recovery reads can finish out of order; only the latest may update readiness.
    const read=++refreshRead.current,current=()=>mine===generation.current&&threadRef.current?.id===active.id&&read===refreshRead.current;
    setPending("history");setError("");
    try{const value=await api<Conversation>("chat-get",{id:active.id});if(current()){adopt(value);setReady(!value.busy);if(value.busy)setError(SETTLING);else flow.clearStoppedError();}}
    catch(e){
      // The message that was to make this chat never reached the server: the page is as before it.
      if(current()&&neverMade(active,e)){leaveUnmade();setReady(true);setError(shared.TURN_NOT_RECORDED_TEXT);setPending("");return;}
      if(current()){setReady(false);setError(e instanceof Error?e.message:"Reload the private session.");}
    }
    finally{if(current())setPending("");}
  }
  function leaveUnmade(){
    const id=threadRef.current?.id;threadRef.current=null;setThread(null);setHistory(prev=>prev.filter(h=>h.id!==id));
    if(typeof window!=="undefined")window.history.replaceState(null,"",ROOT);
  }
  async function stop(){
    if(ebayBrowseOnly&&flow.pending==="research"){flow.stop();return;}
    shopify.release("stopped");
    // A first seller check is making its chat: Stop reaches it by that id.
    const made=threadRef.current?null:transport.making?.()||null;
    transport.invalidate?.();
    if(sheet==='certificate-evidence'){setSheet(null);setCertificateEvidenceOffer(null);setPsaPending(false);}
    const active=threadRef.current,mine=++generation.current;flight.current?.abort();running.current=true;setPending("stopping");flow.stop();setReady(false);
    const stopped=active?.id??made,current=()=>mine===generation.current&&(threadRef.current?.id===active?.id||!!made&&threadRef.current?.id===made);
    try{
      if(stopped){try{await api("chat-cancel",{id:stopped});}catch{/* A current read settles the result; provider work is never repeated. */}
        const value=await api<Conversation>("chat-get",{id:stopped}).catch(e=>{if(made&&(e as {code?:string})?.code==="chat_not_found")return null;throw e;});
        if(!value){if(current()){flow.clearStoppedError();setError("");setReady(true);}}
        else if(current()){adopt(value);if(value.busy)throw Error(SETTLING);flow.clearStoppedError();setError("");setReady(true);}
      }else if(current()){flow.clearStoppedError();setError("");setReady(true);}
    }catch(e){if(current())setError(e instanceof Error?e.message:"Refresh this conversation before continuing.");}
    finally{if(current()){running.current=false;setPending("");}}
  }
  async function agentTurn(text:string,gradeKept=false):Promise<boolean>{
    // Choices on the page stay until an answer shows cards of its own: "2" or "the cheaper one" got a question back and
    // lost them (blind list 2026-12-24). A question about another card ends them: "Japanese" after it is not about these.
    const own=shared.asksForCard(text),kept=own?null:draft;clearCurrent();
    if(own)choice.current=noCards(text);else if(kept){const grade=gradeAsked(text,kept);flow.setGrade(grade);offerChoice({...kept,grade});}
    let answered=false;
    if(canAct())setSending({text,after:threadRef.current?.messages.length??0});
    try{await task("agent",async(signal,current)=>{
      const active=threadRef.current??emptyThread(),sent=active,made=active!==threadRef.current,carried=saidBefore();
      try{
        const reply=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-send",{id:sent.id,version:sent.version,text,...(gradeKept?{grade_kept:true}:{}),...carried,...(made?{create:true}:{})},s),read:(s:AbortSignal)=>api<Conversation>("chat-get",{id:sent.id},s),sinceVersion:sent.version,accept:shared.recordsOwnTurn(sent,text),signal});if(current()){adopt(reply,true);answered=shared.recordsOwnTurn(sent,text,{acceptedOnly:true})(reply);}}
      catch(e){
        // An older server (a release taken back while this page was open) doesn't let a question make its chat.
        if((made||carried.lookups)&&(e as {code?:string})?.code==="invalid_chat_request")throw Error(shared.PAGE_OUTDATED_TEXT);
        if(current()){const id=active.id,before=active;
        // After the reply's own limit, one short read says what happened; any other failure keeps the usual wait.
        const code=(e as {code?:string})?.code,stalled=code==="catalog_timeout";
        const ambiguous=!code||stalled||code==="client_timeout";
        try{const latest=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-get",{id},s),signal,deadlineMs:stalled?5000:15000});
          if(current()){
            if(latest.id!==id||latest.version<before.version)throw e;
            adopt(latest);
            // A dropped acknowledgement can hide a completed write. A server rejection still belongs to this request.
            if(ambiguous&&!latest.busy&&shared.recordsOwnTurn(before,text,{acceptedOnly:true})(latest)){answered=true;return;}
            if(stalled&&!latest.busy&&!shared.recordsOwnTurn(before,text)(latest))throw Object.assign(new Error(shared.TURN_NOT_RECORDED_TEXT),{code:"turn_not_recorded"});}
        }catch(f){if((f as {code?:string})?.code==="turn_not_recorded")throw f;
          // The question never made its chat: the page stays as it was. Any other failed read leaves the chat unknown:
          // it becomes the page's, so Refresh opens it.
          if(current()&&!(made&&neverMade(active,f))){if(made&&!threadRef.current)adopt(active);setReady(false);}}}throw e;}
    });}finally{setSending(null);}
    // From here the chat's own last question and answer are what a reply is about.
    if(answered&&(own||shared.answerHasCards(threadRef.current))){choice.current=null;setDraft(null);}
    if(answered)setNotice(asides(text));
    return answered;
  }
  async function catalogAction(action:CollectorAction){
    const active=threadRef.current;if(!canAct()||!active?.workspace)return false;
    clearCurrent();choice.current=null;
    let accepted=false;
    // An action's stored message text is built on the server. A recovery read refreshes the
    // chat, but cannot prove which tab submitted the action.
    await task("agent",async(signal,current)=>{
      try{
        const value=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-action",{id:active.id,version:active.version,action,...saidBefore()},s),signal});
        if(current()){
          adopt(value,true);accepted=true;
        }
      }catch(e){
        try{
          const latest=await shared.boundedTurn({send:(s:AbortSignal)=>api<Conversation>("chat-get",{id:active.id},s),signal,deadlineMs:5000});
          if(current())adopt(latest,true);
        }catch{if(current())setReady(false);}
        throw e;
      }
    });
    return accepted;
  }
  // Returns true when the question should go to the catalog agent instead: no URL, and the catalog search found no
  // printing for it. A search box saying "No catalog match" was a dead end that the chat never recorded.
  // The search reads the question without its grade and price, so the same cards come with and without them. It shows
  // cards that carry all of it, or a line saying what they do carry: anything else is the catalog agent's.
  // named: the question names a printing. about: the question this message answers ("the Japanese one"), say: what it
  // answers; shown: the choices it was asked about, which stay when nothing fits.
  async function findCatalog(text:string,urls:string[]=[],{named=false,about="",say=text,shown=null}:{named?:boolean;about?:string;say?:string;shown?:CatalogDraft|null}={}):Promise<boolean>{
    const whole=about?about+", "+say:text,toAgent=!urls.length,asked:{q:string;hint:string|null}=toAgent?shared.searchWords(whole):{q:whole,hint:null};
    if(!canAct())return false;const q=shared.catalogQuery(asked.q.normalize("NFKC")).slice(0,200);
    if(!q){if(toAgent&&shared.withoutPsaGrade(text))return true;clearCurrent();setError("Name the catalog printing before checking a product URL.");return false;}
    clearCurrent();if(!about)choice.current=noCards(text);
    const grade=gradeAsked(text,shown);flow.setGrade(grade);
    let agent=false;
    // The shopper's words show from the first moment, as for a chat turn: the catalog lookup takes about a second
    // before a question goes on to the catalog agent (live walkthrough 2026-12-09).
    if(canAct())setSending({text,after:threadRef.current?.messages.length??0});
    try{await task("catalog",async(signal,current)=>{
      // An older server (a release taken back while this page was open) doesn't know `near` and reads no question itself.
      const search=(words:string)=>{const ask={q:words,offset:0,printing_lookup:true};
        return api<Found>("catalog/search",{...ask,near:true},signal).catch(e=>{if((e as {code?:string})?.code!=="invalid_catalog_request")throw e;return api<Found>("catalog/search",ask,signal);});};
      let result:Found;
      // The choices this message was about stay on the page when it could not be looked up.
      try{result=await search(q);}catch(e){if(shown&&current())setDraft(shown);throw e;}
      let relaxed=result.searched||"";
      // Nothing matched every word: try once more without the question's own words, and say so beside the choices.
      // Without a URL, that second try is used only when it still names a printing by its number.
      if(!result.cards.length&&!result.read&&current()){const q2=shared.questionlessQuery(whole.normalize("NFKC")).slice(0,200);
        if(q2&&q2!==q&&(!toAgent||shared.relaxedNamesPrinting(q2))){const second=await search(q2);if(second.cards.length){result=second;relaxed=q2;}}}
      if(!current())return;
      const total=result.total??result.cards.length;
      // More than a page: the cards with that number are on it.
      if(asked.hint&&result.checked&&total>result.cards.length){const numbered=(await search(q+" #"+asked.hint).then(r=>r.cards,()=>[])).filter(c=>shared.hasNumber(c,asked.hint));if(!current())return;
        result={...result,cards:[...numbered,...result.cards.filter(c=>!numbered.some(o=>o.card_id===c.card_id))]};}
      // The search read every card with that number: the agent could only ask back for the set.
      if(toAgent&&!about&&!result.cards.length&&result.read&&text.length<=200&&shared.namesOne(text)){hear(text);setLocalTurn(said(text,shared.NOT_IN_CATALOG));return;}
      if(toAgent&&(!result.cards.length||(result.read?!result.checked:named))){
        // The agent's turn reads the question into the chat itself; in a chat it has answered before, it is also told
        // that this is a new question, not a reply.
        if(shown)setDraft(shown);else if(threadRef.current?.workspace)hear(text);
        agent=true;return;
      }
      offerChoice({text:whole,cards:shared.inAskedOrder(result.cards,whole,asked.hint).slice(0,12),product_urls:shown?.product_urls||urls,grade,total,...(relaxed?{relaxed}:{})});
      // Saving what the question said held its cards back 5 to 6 seconds (live 2026-12-24).
      hear(about?answered(about,say):text);
      if(shared.asksForeign(whole))setLocalTurn(said(text,shared.ONLY_JA_EN));
      sayLimit(text);
    });}finally{if(!agent)setSending(null);}
    return agent;
  }
  // The message's own PSA grade; none where it names a range, another grader or a raw card; else the grade of the
  // question it answers, else the chat's or the saved one.
  const gradeAsked=(text:string,before:CatalogDraft|null=null):string=>shared.keptGrade(text)||(shared.gradeRange(text)||shared.otherGrade(text)?"":before?.grade||shopGrade());
  // A question and its answer, read into the chat together for the card asked for; the question's grade and price were
  // read when it was asked, and may have changed since ("PSA 9 instead").
  const answered=(about:string,text:string)=>shared.withoutGradeOrPrice(about)+", "+text;
  // The page's latest question and the printings offered for it, none where it found none: only these can be answered.
  // "The English one" is still about them once one of them is being compared. null: the chat's last question is newer.
  const choice=useRef<CatalogDraft|null>(null);
  function offerChoice(next:CatalogDraft){choice.current=next;setDraft(next);}
  const noCards=(text:string):CatalogDraft=>({text,cards:[],product_urls:[],grade:gradeAsked(text)});
  // "the Japanese one", "SV2a", "215/203": which of the cards shown, or the answer to what Pot just asked. Read alone, it
  // found nothing and the chat refused it (live 2026-12-24). False when the message is a question of its own.
  async function answerChoice(value:string):Promise<boolean>{
    const say=shared.corrected(value),words=shared.refines(say);if(!words)return false;
    if(card&&shared.narrow([card],words).length){if(shared.commerceIntent(value)||shared.keptGrade(value))return false;setError("");setLocalTurn(said(value,cardLine(card)));return true;}
    const last=draft||choice.current,turn=last?null:shared.lastCatalogTurn(threadRef.current?.messages),shown=last?.cards.length?last:null;
    const about=last?.catalogOnly?"":shared.askedAgain((last||turn)?.text,say),text=about+", "+say,cards:Card[]=(last||turn)?.cards||[];
    // The catalog agent narrows its own list by language or set where the two together name too much for a search.
    if(!about||text.length>200||!shown&&!words.number&&!shared.namesPrinting(text))return false;
    const all=(list:CatalogDraft)=>(list.total??0)<=list.cards.length,fits=(list:Card[])=>shared.narrow(list,words) as Card[];
    let kept=(shown?all(shown):words.number?.total)?fits(cards):[],from=about;
    // "No, the Japanese one": not among the cards the earlier answer left, but on the question's first list.
    if(!kept.length&&shown?.first&&all(shown.first)&&fits(shown.first.cards).length){kept=fits(shown.first.cards);from=shown.first.text;}
    if(kept.length){
      const grade=gradeAsked(value,draft);clearCurrent();flow.setGrade(grade);
      offerChoice({text:from+", "+say,cards:kept,product_urls:shown?.product_urls||[],grade,...(shown?{first:shown.first||shown}:{})});hear(answered(from,say));return true;
    }
    if(!await findCatalog(value,[],{named:!shown,about,say,shown}))return true;
    setSending(null);
    if(words.number||!last)return false;
    setLocalTurn(said(value,shown?shared.NOT_AMONG_SHOWN:shared.NOT_IN_CATALOG));return true;
  }
  // "alt art", "which one is the SAR?", "the second one": read from the cards on the page, with no search. Choices are cut
  // to the ones meant, and stay when none is; an answer's own cards take a place in the list only. Nothing is selected.
  // The same while one of them is being compared, and for an answer put right ("actually the rainbow"): what the cards left
  // don't have is looked for on the question's first list.
  function pickFromPage(value:string):boolean{
    const say=shared.corrected(value),page=draft||(choice.current?.cards.length?choice.current:null),turn=page||choice.current?null:shared.lastCatalogTurn(threadRef.current?.messages);
    // An answer's own list may be cut, so only a place in it is certain.
    let from:CatalogDraft|null=page||(turn?.cards.length?{text:turn.text,cards:turn.cards,product_urls:[],grade:shopGrade(),total:Infinity}:null);
    const whole=(list:CatalogDraft)=>(list.total??0)<=list.cards.length,pick=(list:CatalogDraft|null)=>list&&shared.pickChoice(say,list.cards,{whole:whole(list)});
    let picked=pick(from);
    // "The first one instead", with one card left, is not that card.
    if(from?.first&&(!picked?.cards||shared.putsRight(value)&&picked.cards.length===from.cards.length)){const again=pick(from.first);if(again?.cards){picked=again;from=from.first;}}
    if(!from||!picked||!page&&!picked.place)return false;
    setError("");
    if(card&&picked.cards?.length===1&&picked.cards[0].card_id===card.card_id){setLocalTurn(said(value,cardLine(card)));return true;}
    if(picked.cards||page&&!draft){
      const grade=gradeAsked(value,draft),{first,...list}=from;clearCurrent();flow.setGrade(grade);
      offerChoice(picked.cards?{...list,text:list.text+", "+say,cards:picked.cards,grade,total:whole(list)||picked.place?undefined:list.total,first:first||list}:{...from,grade});
      if(picked.cards)hear(answered(list.text,say));
    }
    if(picked.said)setLocalTurn(said(value,picked.said));
    return true;
  }
  // The question goes to the catalog agent, so it is answered and kept in the chat. A typed PSA grade is taken out
  // (the catalog stops at a grade it cannot verify) and kept for the seller-listing check of the card chosen next.
  // Never when the message also says what it does not want or names another scale: see keptGrade.
  // The chat records the shopper's own words; the server asks the catalog without the grade (grade_kept).
  async function askAgent(text:string){
    const grade=shared.keptGrade(text)&&shared.withoutPsaGrade(text)?shared.keptGrade(text):"";
    if(grade)flow.setGrade(grade);
    // After an answer that found no card the note read as a contradiction, and that answer already says to leave the
    // grade out (live walkthrough 2026-12-09). The grade is still kept for the next card chosen.
    if(await agentTurn(text,!!grade)&&grade&&shared.answerHasCards(threadRef.current))setNotice([asides(text),shared.localize(shared.gradeNotice(grade,listings),languageOf(text))].filter(Boolean).join(" "));
  }
  // Said beside the agent's answer: cards it can't leave out, a price limit it doesn't lift.
  const asides=(text:string):string=>[shared.rulesOut(text)&&shared.answerHasCards(threadRef.current)?shared.NOT_LEFT_OUT:"",limitStill(text)].filter(Boolean).map(line=>shared.localize(line,languageOf(text))).join(" ");
  // "No limit": the limit in force and what changes it, else "".
  const limits=()=>[requestOf().budget,shared.hasBudget(budget,budgetCurrency)?{minor:budget,currency:budgetCurrency}:null];
  const limitStill=(text:string):string=>listings&&shared.asksNoLimit(text)&&limits().some(Boolean)?shared.limitHolds(...limits()):"";
  const sayLimit=(text:string)=>{const line=limitStill(text);if(line)setLocalTurn(prev=>prev||said(text,line));};
  async function searchCatalog(query:string){
    clearCurrent();choice.current=null;
    await task("catalog",async(signal,current)=>{const result=await api<{cards:Card[];total:number}>("catalog/search",{q:query,offset:0,printing_lookup:true},signal);if(current())setDraft({text:query,cards:result.cards.slice(0,12),product_urls:[],grade:"",catalogOnly:true,total:result.total});});
  }
  // turn: the shopper's line and Pot's answer that led to this check, shown beside it; any earlier pair goes.
  async function researchCard(value:Card,urls?:string[],requestedGrade?:string,turn?:{asked:string;answer:string;lang:string},intent?:GradedIntent){
    if(browsingBeta&&!readOnlyOffers){setSheet("offers");return;}
    if(!canAct() || intent && value.language!==intent.language)return;
    if(!choice.current?.cards.some(c=>c.card_id===value.card_id))choice.current=null; // another card than those offered
    setGradedOfferSearch(intent?{cardId:value.card_id,intent}:null);setLocalTurn(turn||null);
    const productUrls=shared.urlsForResearch({cardId:value.card_id,explicit:urls,draft,active:researchUrlContext.current});
    researchUrlContext.current={cardId:value.card_id,urls:productUrls};
    // Explicit chat instructions still choose their requested search. A new grade filter
    // supersedes an inherited PSA preference for a refresh or historical lookup.
    const grade=requestedGrade??(requestedGradeFor(customGradeFilter&&{customGrade:true,researchGrade:customGradeFilter.researchGrade},shared.gradeForResearch({cardId:value.card_id,draft,currentCardId:card?.card_id,researchCardId:flow.research?.card_id,currentGrade:flow.grade,restored:restoredResearchAnchor,preferences:threadRef.current?.workspace?.result?.preferences,request:requestOf()})));
    flow.setGrade(grade);setRestoredResearchAnchor(false);setDraft(null);setCard(value);setCertificate("");setSheet("compare");setError("");
    const query=shared.cardResearchQuery(value,grade?`PSA ${grade}`:"");
    if(!checkShopify||card?.card_id!==value.card_id)shopify.reset();
    setRequestedMarkets({cardId:value.card_id,sources:selectedSources});
    if(!primaryMarkets.length)flow.reset();
    if(!selectedSources.length){soldReference.reset();return;}
    const checks:Promise<unknown>[]=[];
    if(primaryMarkets.length)checks.push(flow.researchOffers({card_id:value.card_id,query,platforms:primaryMarkets,...(productUrls.length?{product_urls:productUrls}:{})}));
    if(checkShopify)checks.push(shopify.check(value.card_id,query));
    if(soldReferenceEnabled)checks.push(soldReference.load(value.card_id));
    await Promise.all(checks);
  }
  async function researchPsa10(){
    if(!canAct())return;
    const active=threadRef.current;
    if(active?.workspace?.needs_reconfirmation){setError("The catalog changed. Reconfirm the exact printing before checking seller claims.");return;}
    const message=[...(active?.messages||[])].reverse().find(m=>m.role==="assistant"&&!m.commerce&&!m.local&&m.status==="accepted");
    const value=shared.researchShortcutCard({activeCard:card,draft,message,targetId:active?.target?.card_id,workspace:active?.workspace,researchCardId:flow.research?.card_id});
    if(!value){if(draft)setDraft({...draft,grade:"10"});setError("Choose an exact catalog printing before finding PSA 10 seller claims.");return;}
    // This explicit search is for this printing and grade, not an earlier URL.
    await researchCard(value,[],"10");
  }
  async function historicalResearch(id:string){
    let value:Card|undefined;
    await task("catalog",async(signal,current)=>{const d=await api<{card:Card}>("catalog/card",{card_id:id},signal);if(current())value=d.card;});
    if(value)await researchCard(value,[]);
  }
  // A card's page opened by its address: "opened" once its card is known, "unknown" when the catalog has no such card, and
  // "failed" when it could not be read this time.
  async function openCard(id:string,still:()=>boolean):Promise<"opened"|"unknown"|"failed">{
    let value:Card|undefined,unknown=false;
    // The catalog keeps a card's set beside its record: without it the page says "SWSH7", not the set's name.
    await task("catalog",async(signal,current)=>{const d=await api<{card:Card;set?:{name?:string|null}|null}>("catalog/card",{card_id:id},signal).catch(e=>{unknown=(e as {code?:string})?.code==="catalog_record_unavailable";throw e;});if(current())value=d.card&&!d.card.set_name&&d.set?.name?{...d.card,set_name:d.set.name}:d.card;});
    if(value?.card_id!==id)return unknown||value?"unknown":"failed";
    if(still())void researchCard(value,[]);
    return "opened";
  }
  // The same card in its other sets and versions, in its language.
  async function otherVersions(value:Card):Promise<Card[]>{
    const found=await api<{cards:Card[]}>("catalog/search",{q:value.name,offset:0});
    return found.cards.filter(other=>other.card_id!==value.card_id&&other.language===value.language&&other.name===value.name).slice(0,8);
  }
  function openCertificateEvidence(offer:Offer){if(!canAct())return;setCertificateEvidenceOffer(offer);setSheet("certificate-evidence");}
  function useCertificateNumber(number:string){if(!certificateEvidenceOffer||readOnlyOffers)return;setCertificateOfferId(certificateEvidenceOffer.offer_id);setCertificate(number);setSheet("psa");}
  function openCertificate(offer:Offer){setCertificateOfferId(offer.offer_id);setCertificate(offer.certificate?.number_claim||offer.certificate_number_claim||"");setSheet("psa");}
  // stay: the card hub shows the quote in place, so the sheet does not switch to the forwarder review.
  async function prepareHandoff(listingId?:string,stay=false){
    setError("");
    await flow.prepareHandoff(listingId, bnsSandboxPreview&&!stay ? ()=>setSheet("handoff") : undefined);
  }
  useEffect(()=>{
    if(!bnsSandboxPreview && flow.receipt)setSheet(current=>current==="compare"||current==="handoff"?"handoff":current);
  },[flow.receipt,bnsSandboxPreview]);
  const cardLine=(value:Card)=>{const finish=value.card_id.split(":").slice(3).join(":");
    return [value.name,value.set_name,value.set_code,value.collector_number,finish&&variantLabel(finish)].filter(Boolean).join(" · ");};
  async function send(text:string){
    const value=text.trim();if(!value||!canAct())return;lastLanguage.current=languageOf(value);setNotice("");setLocalTurn(null);
    const lookup=browsingBeta?shared.catalogSearchCommand(value):null;
    if(lookup){if(lookup.error){setError(lookup.error);return;}await searchCatalog(lookup.query);return;}
    // Show the buying steps that are available in this preview. Checkout starts on a chosen offer.
    const unsupported=shared.unsupportedAsk(value);
    if(unsupported){setError("");await noteTurn("unsupported",value,shared.unsupportedAnswer(unsupported,answerFlags));return;}
    // A history question keeps the card and seller comparison on screen.
    if(card&&shared.asksCurrentPriceHistory(value)){setError("");await noteTurn("price_history",value,shared.priceHistoryNote(answerFlags));return;}
    if(card&&shared.currentPrintingReminder(value)){
      setError("");setLocalTurn({asked:value,answer:cardLine(card),lang:languageOf(value)});return;
    }
    if(card&&shared.buyingAdviceAboutCard(value)){
      setError("");await noteTurn("buying_advice",value,shared.BUYING_ADVICE);return;
    }
    if(pickFromPage(value)){sayLimit(value);return;}
    // "Which one is the alt art?" is answered from the cards last shown, not sent to the catalog as a refinement.
    const altArt=shared.altArtAnswer(value,draft?.cards.length?draft.cards:[...(threadRef.current?.messages||[])].reverse().find(m=>m.role==="assistant"&&m.cards?.length)?.cards||[]);
    if(altArt){setError("");if(draft)setLocalTurn(said(value,altArt));else await noteTurn("alt_art",value,altArt);return;}
    // A message that only changes the grade ("actually PSA 9 instead"): check the card on screen at that grade, or
    // keep the grade for the card chosen next.
    // With a card on screen, a grade question naming nothing else ("how much is a PSA 9?", "PSA 10 price?") is the same.
    const typed=shared.keptGrade(value);
    const standaloneGrade=shared.requestedStandaloneGrade(value);
    if(standaloneGrade===""){
      setError("");await noteTurn("grade",value,shared.INVALID_GRADE_NOTICE);return;
    }
    const onlyGrade=standaloneGrade||(card&&typed&&!shared.questionlessQuery(shared.withoutPsaGrade(value))?typed:"");
    if(onlyGrade){
      if(customGradeFilter&&!customGradeFilter.selectPsaGrade(onlyGrade)){
        setError("");setLocalTurn(said(value,"That PSA grade is unavailable in the Grade filter. Choose a listed grade, such as PSA 9 or PSA 10."));return;
      }
      // The chat keeps the grade (and the turn); the card on screen is then checked at it.
      if(card&&listings){const answer=shared.gradeFilteredNotice(onlyGrade),kept=await noteTurn("grade",value,answer);
        await researchCard(card,undefined,onlyGrade,kept?undefined:said(value,answer));return;}
      const started=!!threadRef.current?.messages?.length||!!draft;
      flow.setGrade(onlyGrade);if(draft)offerChoice({...draft,grade:onlyGrade});setError("");
      await noteTurn("grade",value,shared.gradeOnlyNotice(onlyGrade,{listings,started}));return;
    }
    // A new price limit or grade and nothing else ("make it under $300", "raw instead"): the cards stay, their checks follow.
    const terms=listings&&(draft||card)?shared.onlyTerms(value):null,regraded=!!terms?.grade&&(!!typed||shared.otherGrade(value)&&!shared.typedPsaGrade(value));
    // "PSA only, no CGC": the grade in force stays. "No limit": the limit does.
    const inForce=terms?.grade&&!regraded&&shared.staysGraded(value)?draft?.grade||shopGrade():"",limitless=!!terms?.price&&shared.asksNoLimit(value);
    if(terms&&(!terms.price||limitless||requestRecord.typedBudget(value))&&(!terms.grade||regraded||inForce)){
      setError("");hear(value);const psa=typed||inForce,answer=[!terms.grade?"":psa?shared.gradeOnlyNotice(psa,{listings,started:true}):shared.ANY_GRADE,limitless?shared.limitHolds(...limits()):!terms.grade?shared.LIMIT_KEPT:""].filter(Boolean).join(" ");
      if(regraded){flow.setGrade(typed);if(card){await researchCard(card,undefined,typed,said(value,answer));return;}if(draft)offerChoice({...draft,grade:typed});}
      setLocalTurn(said(value,answer));return;
    }
    if(await answerChoice(value)){sayLimit(value);return;}
    if(!typed&&!shared.namesPrinting(value)&&(shared.typedPsaGrade(value)||shared.gradeRange(value))){
      // Preserve exclusions and ranges verbatim. They cannot safely become a
      // search with the grading words removed or an exact seller filter.
      if(shared.withdrawsGrade(value,shopGrade())||shared.gradeRange(value)){
        flow.setGrade("");
      }
      await agentTurn(value);return;
    }
    const intent=shared.commerceIntent(value);
    if(!intent){
      // A card named by its number, set or type is searched for at once; the catalog agent asked back for words the
      // shopper had already said (live 2026-12-24).
      if(!shared.namesPrinting(value)){await agentTurn(value);return;}
      if(await findCatalog(value,[],{named:true})){setSending(null);await askAgent(value);}
      return;
    }
    if(intent.kind==='catalog_request'){await agentTurn(value);return;}
    if(browsingBeta&&!readOnlyOffers){
      if(intent.kind==="research"&&typed&&!intent.product_urls?.length&&shared.catalogQuery(value.normalize("NFKC")))await askAgent(value);
      else setSheet("offers");
      return;
    }
    if(readOnlyOffers&&intent.kind!=="research"){setSheet("compare");setError(manualMercariHandoff&&(intent.kind==="handoff"||intent.kind==="select")?"Choose Check with Buy&Ship HK on the Mercari listing you want to review.":bnsSandboxPreview&&(intent.kind==="handoff"||intent.kind==="select"||intent.kind==="variant")?"Open a SNKRDUNK or Mercari offer to ask Buy&Ship for its exact price.":"BNS quotes, certificate lookups, orders and payments are disabled here.");return;}
    if(intent.kind==="research"){
      // A question that names only the card on screen by its number checks that card, as Check again does. A grade
      // request keeps its own path (PSA 10 rechecks the conversation first), and a URL is a new product to check.
      const sameCard=!!card&&!intent.product_urls?.length&&!/\bPSA\s*\d/i.test(value.normalize("NFKC"))&&shared.refersToCard(shared.questionlessQuery(value.normalize("NFKC")),card);
      if(/^(?:refresh|refresh offers|check again)[.!]?$/i.test(value)&&card)await researchCard(card);
      else if(sameCard&&card)await researchCard(card,undefined,undefined,shared.asksPriceHistory(value)?said(value,shared.priceHistoryNote(answerFlags)):undefined);
      // Asked as it would be without its price or grade; in a chat the agent has answered before, told as a new question.
      else if(!intent.product_urls?.length&&!shared.namesPrinting(value)){if(threadRef.current?.workspace)hear(value);await askAgent(value);}
      else if(await findCatalog(value,intent.product_urls||[]))await askAgent(value);
    }else if(intent.kind==="select"){
      // Visible board filters and sorting are local presentation state. Never
      // interpret a numeric chat choice against a different source-order array.
      setSheet("compare");flow.setError("Choose the listing’s Select button in the current comparison so the exact seller URL is clear.");
    }else if(intent.kind==="variant"){setSheet("handoff");flow.pickVariant(intent.index);}
    else if(intent.kind==="handoff"){
      if(intent.country&&intent.country!==flow.country||intent.state&&intent.state!==flow.region){if(intent.country)flow.setCountry(intent.country);if(intent.state)flow.setRegion(intent.state);setSheet("compare");flow.setError("Destination updated. Review the selected listing and continue explicitly.");return;}
      await prepareHandoff();
    }else if(intent.kind==="psa"){setCertificate(intent.certificate_number||"");setSheet("psa");}
  }
  async function saveCard(value:Card,messageId?:string){
    const existing=bookmarks.find(b=>b.card.card_id===value.card_id);
    // What the click asked for, so the button never names the opposite action while the save settles.
    if(canAct())setWatchIntent({cardId:value.card_id,add:!existing});
    try{await task("save",async(signal,current)=>{
      let active=threadRef.current,sourceMessage=messageId,sent=false;
      // Watch from the card hub names no message. The card is usually on an answer already in this chat, which the
      // bookmark accepts as its source; asking the catalog again first took ~8 s (live walkthrough 2026-12-08).
      if(!existing&&!sourceMessage&&active)sourceMessage=[...active.messages].reverse().find(m=>m.role==="assistant"&&m.status==="accepted"&&
        (m.cards||[]).some(c=>c.card_id===value.card_id))?.id;
      if(!existing&&!sourceMessage){const made=!active;active??=emptyThread();active=await api<Conversation>("chat-send",{id:active.id,version:active.version,text:"Inspect catalog record "+value.card_id,...saidBefore(),...(made?{create:true}:{})},signal);sent=true;sourceMessage=[...active.messages].reverse().find(m=>m.status==="accepted"&&m.cards?.some(c=>c.card_id===value.card_id))?.id;}
      if(!existing&&(!active||!sourceMessage))throw Error("The catalog agent could not confirm this record for saving.");
      const result=await changeBookmark({api,cardId:value.card_id,existingId:existing?.id,signal,payload:existing?{id:existing.id}:{conversation_id:active!.id,message_id:sourceMessage,card_id:value.card_id}});
      if(!current())return;if(result.bookmarks){saves.current++;setBookmarks(result.bookmarks);setBookmarksLoaded(true);}setBookmarkUnverified(result.unverified);
      // A bookmark changes nothing in the chat. Only a chat-send made here did, and its answer is the current chat; the
      // extra chat read added about a second to every Watch (live walkthrough 2026-12-09).
      if(sent&&active)adopt(active);if(result.error)throw result.error;
    });}finally{setWatchIntent(null);}
  }
  async function updatePreferences(nextBudget:number,currency:string,grade:string,country:string,region:string,startBrief=false){
    if(!canAct())return;
    if(!threadRef.current?.workspace){
      if(!startBrief){setError("Ask a collecting question before sending preferences to the catalog agent.");return;}
      const question=`Find ${card?.name || "Pokémon"} cards within my delivered budget of ${shared.money(nextBudget,currency)} ${currency}.`;
      if(!await agentTurn(question) || !threadRef.current?.workspace) return;
    }
    // Saved preferences replace a grade typed earlier in this chat.
    if(await catalogAction({type:"preferences",preferences:preferencePatch(nextBudget,currency,grade,country)}))flow.setRegion(region);
  }
  function newChat(){
    if(running.current||flow.running.current||shopify.running.current||psaPending||transportRunning.current)return false;
    const previous=threadRef.current;
    generation.current++;asked.current=[];choice.current=null;flight.current?.abort();transport.invalidate?.();setThread(null);threadRef.current=null;
    clearCurrent();savedGradeSeen.current="";lastLanguage.current="unknown";setTypedBudget(null);flow.setGrade("");
    setBudget(null);setBudgetCurrency(null);setGradePreference("");flow.setCountry("HK");flow.setRegion("");setError("");setPending("");
    // The address alone (see adopt): asking the router for it reloaded the whole page, 2 seconds for an empty chat (live
    // 2026-12-24). A first answer can have written its address before Next delivers the search-param update.
    if((desired||previous)&&typeof window!=="undefined")window.history.replaceState(null,"",ROOT);
    // What the reload used to mend: a save whose outcome was never read back keeps the page from acting.
    if(listsMissing.current||bookmarkUnverified)void loadLists();
    return true;
  }
  function resume(id:string){if(running.current||flow.running.current||shopify.running.current||psaPending||transportRunning.current)return;setSheet(null);if(id!==thread?.id&&typeof window!=="undefined")window.history.replaceState(null,"",ROOT+"?conversation="+encodeURIComponent(id));}
  function toggleCompare(id:string){if(!canAct())return;setCompareIds(prev=>prev.includes(id)?prev.filter(v=>v!==id):prev.length<2?[...prev,id]:[prev[1],id]);}
  const messages=thread?.messages||[],cards=[...new Map([...messages.flatMap(m=>m.cards||[]),...(draft?.cards||[]),...bookmarks.map(b=>b.card),...(card?[card]:[])].map(c=>[c.card_id,c])).values()].slice(0,100),
    latestCatalogMessage=[...messages].reverse().find(m=>m.role==="assistant"&&!m.commerce&&!m.local&&m.status==="accepted"),feedback=thread?.workspace?.collecting_feedback||{};
  // A full history or shortlist must leave room for the printing currently open in seller comparison.
  if (card && cards.length===100 && !cards.some(item=>item.card_id===card.card_id)) cards[cards.length-1]=card;
  const restoringConversation=!ready&&!!desired&&!thread;
  const typedGradeShown=chatGrade(thread);
  const gradeBrief=typedGradeShown===null?(thread?.workspace?gradePreference||"Any grade":"Your brief")
    : typedGradeShown?`PSA ${typedGradeShown} · this chat`:"Any grade · this chat";
  // personalApi: the owner-state API, for panels that read and save the shopper's own records (Watchlist targets).
  return {madeHere:madeHere.current,bookmarksLoaded,personalApi:api,readQuotePreview,notice,localTurn,sending,watchIntent,selectedSources,requestedMarkets,temporaryComparison:transport.isTemporaryComparison?.()===true,gradedOfferSearch,gradeBrief,typedGrade:typedGradeShown??"",typedBudget,ready,restoringConversation,error:error||flow.error,pending:pending||flow.pending||(shopify.pending?"shopify":"")||(transportPending?"commerce":"")||(psaPending?"psa":""),thread,history,bookmarks,bookmarkUnverified,messages,cards,draft,card,sheet,restoredResearchAnchor,certificate,certificateOfferId,openCertificate,certificateEvidenceOffer,openCertificateEvidence,useCertificateNumber,budget,budgetCurrency,gradePreference,compareIds,feedback,latestCatalogMessage,flow,shopify,soldReference,
    transport,setPsaPending,setSheet,setError,setCertificate,send,searchCatalog,researchCard,openCard,otherVersions,researchPsa10,historicalResearch,prepareHandoff,saveCard,updatePreferences,newChat,resume,toggleCompare,catalogAction,refreshConversation,stop};
}
