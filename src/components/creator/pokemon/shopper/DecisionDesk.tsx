"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronLeft, ClipboardList, Layers3, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import s from "./DecisionDesk.module.css";

type Brief = {
  language: string | null; condition: string | null; grade: string | null;
  currency: string; budgetMinor: number | null; budgetBasis: string; destination: string | null;
};
type Printing = { id: string; concept: string; name: string; set: string; number: string; language: string; finish: string; edition: string };
type Offer = {
  id: string; sourceId: string; title: string; seller: { name: string } | null;
  price: { minor: number | null; currency: string | null }; grade: { label: string; condition: string | null };
  certificate: { label: string }; budget: string; observedAt: string; freshUntil: string;
  group: string | null; selectable: boolean; freshness: string; notes: string[];
};
type Proposal = {
  id: string; version: number; goal: string; constraints: Brief; state: string; saved: boolean; selectionNeedsReview: boolean;
  catalog: { candidates: Printing[]; target: Printing | null };
  comparison: { exact: Offer[]; unresolved: Offer[]; alternatives: Offer[]; excluded: Offer[]; duplicateObservations: number; partial: boolean };
  recommendations: { offerId: string; reason: string; tradeOff: string }[];
  shipping: { components: { total: Offer["price"] } };
  selection: { offerId: string } | null; allowedNextActions: string[];
};
type Project = { id: string; version: number; name: string; proposalIds: string[] };
type History = { proposals: { id: string; goal: string; wasSaved: boolean }[]; projects: Project[] };
type Brand = { name: string; recommender: string; accent: string; capabilities: string[] };

const defaultBrief: Brief = { language: null, condition: null, grade: null, currency: "JPY",
  budgetMinor: null, budgetBasis: "item", destination: null };
const countries: Record<string, string> = { HK: "Hong Kong", US: "United States", JP: "Japan", SG: "Singapore", GB: "United Kingdom" };
const digits = (currency: string) => currency === "JPY" ? 0 : 2;
const price = ({ minor, currency }: Offer["price"]) => minor === null || !currency ? "Unknown" :
  new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "code" }).format(minor / 10 ** digits(currency));
const messages: Record<string, string> = {
  choose_printing: "I found catalog options for your brief. Choose the exact printing to compare seller evidence.",
  clarification_needed: "I couldn’t resolve that request in this fixture catalog. Try Pikachu or Charizard ex, with a set code or printed number if you know it.",
  compare: "The printing is confirmed. Review the asks, evidence gaps and delivery costs before you choose.",
  partial: "One sample channel is unavailable. The comparison contains the evidence that returned.",
  no_supply: "Your printing is confirmed. There are no sample listings for it.",
  review_required: "Your printing is confirmed. The available evidence needs review before you can choose an offer.",
};
const errors: Record<string, string> = {
  version_conflict: "This decision changed in another tab. I reloaded the latest version. Review it before trying again.",
  session_expired: "This fixture session expired. Start a new session to keep working.",
  not_found: "That decision is unavailable in this session.",
  offer_unavailable: "That offer can no longer be selected. Refresh the evidence and review again.",
  action_unavailable: "That action is unavailable for the current evidence. Refresh and review again.",
  project_limit: "This fixture wantlist holds up to eight decisions.",
  rate_limited: "Too many requests. Try again in a minute.",
};

async function call<T>(operation: string, input: object = {}): Promise<T> {
  const response = await fetch("/api/pot/v1/decision", {
    method: "POST", headers: { "content-type": "application/json", "x-collector-intent": "decision" },
    body: JSON.stringify({ operation, input }), signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "decision_unavailable");
  return data.result as T;
}

function CardMark({ card }: { card: Printing }) {
  return <div className={s.cardMark} data-concept={card.concept} aria-label="Illustrative card marker" role="img">
    <span>{card.set}</span><Sparkles size={24} aria-hidden="true"/><small>{card.number}</small>
  </div>;
}

function OfferCard({ offer, proposal, busy, select }: {
  offer: Offer; proposal: Proposal; busy: boolean; select: () => void;
}) {
  const recommendation = proposal.recommendations.find(row => row.offerId === offer.id);
  const selected = proposal.selection?.offerId === offer.id;
  return <article className={s.offer} data-selected={selected}>
    <div className={s.offerTop}>
      <div><span className={s.kicker}>Sample offer {offer.sourceId.toUpperCase()}</span><h3>{offer.seller?.name ?? "Seller unknown"}</h3></div>
      {selected && <span className={s.badge}><Check size={13}/> Chosen</span>}
    </div>
    <p className={s.ask}>Item ask</p>
    <strong className={s.price}>{price(offer.price)}</strong>
    <p className={s.muted}>{offer.grade.label}{offer.grade.condition && " · " + offer.grade.condition}</p>
    {recommendation && <>
      <p className={s.reason}><Sparkles size={14}/> {recommendation.reason}</p>
      <p className={s.muted}>{recommendation.tradeOff}</p>
    </>}
    <dl className={s.evidence}>
      <div><dt>Item photo</dt><dd>Unavailable</dd></div>
      <div><dt>Certificate record</dt><dd>{offer.certificate.label}</dd></div>
      <div><dt>Delivered total</dt><dd>{price(proposal.shipping.components.total)}</dd></div>
      <div><dt>Observed</dt><dd><time dateTime={offer.observedAt}>{new Date(offer.observedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time> · {offer.freshness}</dd></div>
    </dl>
    {offer.notes.map(note => <p className={s.muted} key={note}>{note}</p>)}
    {offer.selectable && !selected && <button type="button" className={s.secondary} disabled={busy} onClick={select}>Choose {offer.seller?.name ?? "offer"} <ArrowRight size={15}/></button>}
  </article>;
}

export default function DecisionDesk({ brand }: { brand: Brand }) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [goal, setGoal] = useState("");
  const [brief, setBrief] = useState(defaultBrief);
  const [budget, setBudget] = useState("");
  const [history, setHistory] = useState<History>({ proposals: [], projects: [] });
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [projectName, setProjectName] = useState("");
  const [showBrief, setShowBrief] = useState(false);
  const lock = useRef(false);
  const pendingRead = useRef(false);
  const starting = useRef<{ id: string; signature: string } | null>(null);
  const projectStart = useRef<{ id: string; name: string } | null>(null);
  const proposalId = useCallback(() => new URLSearchParams(window.location.search).get("decision"), []);

  const show = useCallback((record: Proposal | null) => {
    setProposal(record);
    setGoal(record?.goal ?? "");
    const next = record?.constraints ?? defaultBrief;
    setBrief(next);
    setBudget(next.budgetMinor === null ? "" : String(next.budgetMinor / 10 ** digits(next.currency)));
  }, []);

  const load = useCallback(async (session: boolean): Promise<void> => {
    if (lock.current) { pendingRead.current = true; return; }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await call<History>(session ? "browser_session" : "list");
      setHistory(result);
      setReady(true);
      const id = proposalId();
      const record = id ? await call<Proposal>("get", { id }) : null;
      if (proposalId() === id) show(record);
    } catch (failure) {
      setError(errors[(failure as Error).message] || "The desk is unavailable. Try loading it again.");
    } finally {
      lock.current = false;
      setBusy(false);
      if (pendingRead.current) {
        pendingRead.current = false;
        void load(false);
      }
    }
  }, [proposalId, show]);

  useEffect(() => {
    void load(true);
    const onBack = () => { show(null); void load(false); };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [load, show]);

  useEffect(() => {
    if (!proposal?.comparison.exact.length) return;
    const expiry = Math.min(...proposal.comparison.exact.map(row => Date.parse(row.freshUntil)));
    const delay = expiry - Date.now();
    if (delay <= 0) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      if (proposalId() !== proposal.id) return;
      try {
        const current = await call<Proposal>("get", { id: proposal.id });
        if (active) setProposal(previous => previous?.id === current.id && previous.version <= current.version ? current : previous);
      } catch {
        // Explicit refresh remains available after a transient read failure.
      }
    }, delay + 100);
    return () => { active = false; window.clearTimeout(timer); };
  }, [proposal, proposalId]);

  function navigate(id: string | null) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("decision", id);
    else url.searchParams.delete("decision");
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
  }

  async function action(operation: string, data: object = {}, requestedId?: string) {
    if (lock.current || !ready) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const atStart = proposalId();
    try {
      const input = requestedId ? { id: requestedId, ...data } : proposal ? { id: proposal.id, version: proposal.version, ...data } : data;
      const next = await call<Proposal>(operation, input);
      if (proposalId() === atStart) {
        navigate(next.id);
        show(next);
      }
      setHistory(await call<History>("list"));
    } catch (failure) {
      const code = (failure as Error).message;
      if (code === "version_conflict" && proposal) {
        try {
          const current = await call<Proposal>("get", { id: proposal.id });
          if (proposalId() === atStart) show(current);
        } catch { setError("The latest decision couldn’t be loaded. Try again."); return; }
      }
      setError(errors[code] || "This step couldn’t be completed. Your last saved work is still available. Try again.");
    } finally {
      lock.current = false;
      setBusy(false);
      if (pendingRead.current) { pendingRead.current = false; void load(false); }
    }
  }

  function submitGoal(value = goal) {
    const scale = digits(brief.currency), fraction = scale ? "(?:\\.[0-9]{1," + scale + "})?" : "";
    if (budget && !new RegExp("^[0-9]+" + fraction + "$").test(budget)) {
      setError("Enter a valid budget in " + brief.currency + "."); return;
    }
    const minor = budget ? Math.round(Number(budget) * 10 ** scale) : null;
    if (minor !== null && (minor < 1 || minor > 100_000_000)) {
      setError("Enter a positive budget within the fixture limit."); return;
    }
    const constraints = { ...brief, budgetMinor: minor };
    if (proposal) {
      void action("refine", { goal: value, constraints });
    } else {
      const signature = JSON.stringify([value, constraints]);
      if (starting.current?.signature !== signature) starting.current = { id: crypto.randomUUID(), signature };
      void action("resolve", { goal: value, constraints }, starting.current.id);
    }
  }

  async function updateProject(project?: Project) {
    if (lock.current || !ready) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (project && proposal) {
        await call("project_add", { id: project.id, version: project.version, proposalIds: [proposal.id] });
      } else if (projectName.trim()) {
        if (projectStart.current?.name !== projectName) projectStart.current = { id: crypto.randomUUID(), name: projectName };
        await call("project_create", projectStart.current);
        projectStart.current = null;
        setProjectName("");
      }
      setHistory(await call<History>("list"));
    } catch (failure) {
      const code = (failure as Error).message;
      if (code === "version_conflict") setHistory(await call<History>("list").catch(() => history));
      setError(errors[code] || "The wantlist couldn’t be updated. Try again.");
    } finally {
      lock.current = false;
      setBusy(false);
      if (pendingRead.current) { pendingRead.current = false; void load(false); }
    }
  }

  const target = proposal?.catalog.target;
  const comparison = proposal?.comparison;
  const selectedOffer = comparison?.exact.find(offer => offer.id === proposal?.selection?.offerId);
  const byGroup = new Map<string, Offer[]>();
  for (const offer of comparison?.exact ?? []) {
    const key = offer.group ?? offer.id;
    const rows = byGroup.get(key) ?? [];
    rows.push(offer);
    byGroup.set(key, rows);
  }
  const groups = [...byGroup.values()];
  const otherOffers = comparison ? [
    { title: "Needs checking", rows: comparison.unresolved },
    { title: "Different printing or grade", rows: comparison.alternatives },
    { title: "Excluded", rows: comparison.excluded },
  ] : [];

  return <main className={s.desk} data-accent={brand.accent}>
    <header className={s.masthead}>
      <div className={s.wordmark}><span className={s.logo}><Layers3 size={20}/></span><div>{brand.name}<small>COLLECTOR DESK</small></div></div>
      <div className={s.preview}><span/> Fixture preview</div>
    </header>
    <div className={s.shell}>
      <section className={s.main}>
        {proposal ? <button className={s.back} type="button" disabled={busy} onClick={() => { starting.current = null; navigate(null); show(null); }}>
          <ChevronLeft size={16}/> New decision</button> : <p className={s.kicker}>Curated by {brand.recommender}</p>}
        <h1>{proposal ? "Review your next find." : "Find a card worth keeping."}</h1>
        <p className={s.intro}>{proposal ? "Your collecting brief, exact printing and seller evidence stay together."
          : "Tell us what you collect. We’ll help you confirm the printing and compare the evidence before you choose."}</p>
        <div className={s.assistant}>
          <div className={s.assistantIcon}><Sparkles size={19}/></div>
          <div><strong>{brand.recommender}</strong><p role="status">
            {proposal?.selectionNeedsReview ? "Your offer is stale. Refresh the comparison and make a new selection."
              : proposal ? messages[proposal.state] : "Try a collecting goal or an exact card. Add a language, grade or budget in your brief."}
          </p></div>
        </div>
        <form className={s.composer} onSubmit={event => { event.preventDefault(); submitGoal(); }}>
          <label htmlFor="decision-goal">{proposal ? "Refine your goal" : "What are you looking for?"}</label>
          <div className={s.inputRow}><input id="decision-goal" placeholder="e.g. Pikachu 173/165" value={goal} maxLength={160} required onChange={event => setGoal(event.target.value)}/>
            <button type="submit" className={s.primary} disabled={busy || !ready}>{proposal ? "Apply brief" : "Explore"} <ArrowRight size={16}/></button></div>
        </form>
        {!proposal && <div className={s.chips}>{["Pikachu", "Charizard ex SV4A 349/190"].map(value =>
          <button key={value} disabled={busy || !ready} onClick={() => { setGoal(value); submitGoal(value); }}>{value}</button>)}</div>}
        {busy && <p role="status" className={s.notice}>Checking your decision…</p>}
        {error && <div role="alert" className={s.alert}>{error} <button type="button" disabled={busy} onClick={() => void load(true)}>Reload desk</button></div>}
        {proposal && !target && proposal.catalog.candidates.length > 0 && <section className={s.section}>
          <p className={s.kicker}>01 · Confirm the printing</p><h2>Which card do you mean?</h2>
          <p className={s.muted}>The illustrations identify catalog choices. Item photos are unavailable.</p>
          <div className={s.grid}>{proposal.catalog.candidates.map(card => <article key={card.id} className={s.printing}>
            <CardMark card={card}/><div><h3>{card.name}</h3><p>{card.language === "ja" ? "Japanese" : "English"} · {card.set} · {card.number} · {card.finish}</p>
              <button className={s.secondary} disabled={busy} onClick={() => void action("choose_printing", { printingId: card.id })}>
                Choose {card.language === "ja" ? "Japanese" : "English"} printing <ArrowRight size={14}/></button></div>
          </article>)}</div>
        </section>}
        {target && comparison && <section className={s.section}>
          <div className={s.sectionHeading}><div><p className={s.kicker}>02 · Compare the evidence</p><h2>Seller comparison</h2></div>
            <div className={s.sectionActions}>
              <button type="button" className={s.secondary} disabled={busy} onClick={() => void action("clear_printing")}>Change printing</button>
              <button type="button" className={s.secondary} disabled={busy} onClick={() => void action("refresh")}><RefreshCw size={15}/> Refresh evidence</button>
            </div></div>
          <div className={s.target}><CardMark card={target}/><div><strong>{target.name}</strong>
            <p>{target.language === "ja" ? "Japanese" : "English"} · {target.set} · {target.number} · {target.finish}</p></div><span className={s.badge}><Check size={13}/> Printing confirmed</span></div>
          {comparison.partial && <p className={s.notice}>Partial results. You can refresh the sample channels.</p>}
          {!comparison.exact.length && <p className={s.notice}>{proposal.state === "no_supply" ? "No listings in this sample. Your card target is still saved in this decision." : "No current exact offers satisfy the comparison evidence."}</p>}
          {groups.map(rows => rows?.length ? <div key={rows[0].group ?? rows[0].id}>
            {groups.length > 1 && <p className={s.groupLabel}>{rows[0].grade.label} · {rows[0].grade.condition && rows[0].grade.condition + " · "}{rows[0].price.currency}</p>}
            <div className={s.grid}>{rows.map(offer => <OfferCard key={offer.id} offer={offer} proposal={proposal} busy={busy}
              select={() => void action("select", { offerId: offer.id })}/>)}</div>
          </div> : null)}
          {comparison.duplicateObservations > 0 && <p className={s.muted}>{comparison.duplicateObservations} duplicate observation removed.</p>}
          {otherOffers.map(group => group.rows.length > 0 && <details key={group.title} className={s.details}>
            <summary>{group.title} <span>{group.rows.length}</span></summary>
            {group.rows.map((offer, index) => <div key={offer.id + index}><strong>{offer.title} · {offer.grade.label}</strong>
              <p>{offer.notes.join(" ")} {offer.certificate.label}.</p></div>)}</details>)}
        </section>}
        {proposal && target && selectedOffer && <section className={s.selection} aria-labelledby="decision-selection-heading">
          <p className={s.kicker}>03 · Keep your decision</p>
          <h2 id="decision-selection-heading">{proposal.saved ? "Decision saved." : "Offer selected for review."}</h2>
          <p><strong>{target.name}</strong> · {target.language === "ja" ? "Japanese" : "English"} · {target.set} · {target.number} · {target.finish}</p>
          <dl className={s.evidence}>
            <div><dt>Seller</dt><dd>{selectedOffer.seller?.name ?? "Unknown"}</dd></div>
            <div><dt>Card condition</dt><dd>{selectedOffer.grade.label}{selectedOffer.grade.condition && " · " + selectedOffer.grade.condition}</dd></div>
            <div><dt>Item ask</dt><dd>{price(selectedOffer.price)}</dd></div>
            <div><dt>Delivered total</dt><dd>{price(proposal.shipping.components.total)}</dd></div>
          </dl>
          <p>Your selection records this offer for review. Inventory remains unreserved.</p>
          {!proposal.saved && proposal.allowedNextActions.includes("save") &&
            <button type="button" className={s.primary} disabled={busy} onClick={() => void action("save")}><ClipboardList size={16}/> Save decision</button>}
        </section>}
      </section>
      <aside className={s.rail}>
        <section className={s.panel}><div className={s.panelHeading}><h2>Collecting brief</h2>
          <button className={s.briefToggle} aria-expanded={showBrief} onClick={() => setShowBrief(!showBrief)}>{showBrief ? "Hide" : "Edit"}</button></div>
          <p className={s.muted}>{proposal ? "Changes apply when you submit the brief." : "Optional constraints for your first comparison."}</p>
          <p className={s.briefSummary}>{[brief.language === "ja" ? "Japanese" : brief.language === "en" ? "English" : null,
            brief.grade ? "PSA " + brief.grade : brief.condition, brief.destination ? countries[brief.destination] : null,
            budget ? brief.currency + " " + budget + (brief.budgetBasis === "item" ? " item price" : " delivered") : null]
            .filter(Boolean).join(" · ") || "Any language or grade"}</p>
          <fieldset className={s.brief} data-open={showBrief} disabled={busy}>
            <label>Language<select value={brief.language ?? ""} onChange={e => setBrief({ ...brief, language: e.target.value || null })}><option value="">Any</option><option value="ja">Japanese</option><option value="en">English</option></select></label>
            <label>Card format<select value={brief.condition ?? ""} onChange={e => setBrief({ ...brief, condition: e.target.value || null, grade: null })}><option value="">Any</option><option value="raw">Raw</option><option value="graded">Graded</option></select></label>
            <label>PSA grade<select disabled={brief.condition === "raw"} value={brief.grade ?? ""} onChange={e => setBrief({ ...brief, grade: e.target.value || null, condition: e.target.value ? "graded" : brief.condition })}>
              <option value="">Any</option>{["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5.5", "5", "4.5", "4", "3.5", "3", "2.5", "2", "1.5", "1"].map(g => <option key={g}>{g}</option>)}</select></label>
            <label>Destination<select value={brief.destination ?? ""} onChange={e => setBrief({ ...brief, destination: e.target.value || null })}><option value="">Unspecified</option>{Object.entries(countries).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
            <label>Budget<input inputMode="decimal" value={budget} onChange={e => setBudget(e.target.value)} placeholder="Optional"/></label>
            <label>Currency<select value={brief.currency} onChange={e => { setBrief({ ...brief, currency: e.target.value }); setBudget(""); }}><option>JPY</option><option>USD</option><option>HKD</option></select></label>
            <label className={s.wide}>Budget basis<select value={brief.budgetBasis} onChange={e => setBrief({ ...brief, budgetBasis: e.target.value })}><option value="item">Item price</option><option value="delivered">Delivered cost</option></select></label>
          </fieldset>
          <button className={s.reset} type="button" disabled={busy} onClick={() => {
            const value = proposal?.constraints ?? defaultBrief;
            setBrief(value);
            setBudget(value.budgetMinor === null ? "" : String(value.budgetMinor / 10 ** digits(value.currency)));
          }}>Reset brief edits</button>
        </section>
        <section className={s.panel}><div className={s.serviceTitle}><ShieldCheck size={20}/><h2>Service availability</h2></div>
          <p className={s.muted}>{brand.name} guides the comparison. Sample sellers represent the merchant role. Checkout and payment are disabled.</p>
          <dl className={s.services}><div><dt>Buy&Ship forwarding</dt><dd>Unavailable</dd></div>
            <div><dt>Warehouse inspection</dt><dd>Unknown</dd></div><div><dt>Physical authentication</dt><dd>Unavailable</dd></div></dl>
          <p className={s.muted}>Shipping, tax, duties and authentication fees remain unknown.</p>
        </section>
        {history.proposals.length > 0 && <section className={s.panel}><h2>Resume a decision</h2><div className={s.history}>
          {history.proposals.map(record => <button key={record.id} type="button" disabled={busy} onClick={() => { navigate(record.id); void load(false); }}>
            {record.goal}{record.wasSaved && " · saved"} <ArrowRight size={14}/></button>)}</div></section>}
        {brand.capabilities.includes("save") && <section className={s.panel}><h2>Wantlists</h2>
          {history.projects.map(project => <div className={s.project} key={project.id}><strong>{project.name}</strong>
            <p className={s.muted}>{project.proposalIds.length} / 8 decisions</p>
            <div className={s.history}>{project.proposalIds.map(id => <button key={id} disabled={busy} onClick={() => { navigate(id); void load(false); }}>
              {history.proposals.find(row => row.id === id)?.goal ?? "Open decision"} <ArrowRight size={14}/></button>)}</div>
            {proposal && !project.proposalIds.includes(proposal.id) && <button className={s.secondary} disabled={busy} onClick={() => void updateProject(project)}>Add current decision</button>}
          </div>)}
          <form className={s.projectForm} onSubmit={e => { e.preventDefault(); void updateProject(); }}>
            <label htmlFor="project-name">New wantlist</label><input id="project-name" maxLength={160} required value={projectName} onChange={e => setProjectName(e.target.value)}/>
            <button type="submit" className={s.secondary} disabled={!ready || busy}>Create wantlist</button>
          </form>
        </section>}
      </aside>
    </div>
    <footer className={s.footer}>Powered by Pot · Authored sample data · No live inventory</footer>
  </main>;
}
