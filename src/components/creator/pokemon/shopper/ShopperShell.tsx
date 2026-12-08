"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Bell, Bookmark, ChartNoAxesCombined, GalleryVerticalEnd, History, LogOut, MessageCircle,
  MoreHorizontal, Plus, ReceiptText, Search, Settings2, ShoppingBag, SquarePen, Tag, X,
} from "lucide-react";
import styles from "./ShopperShell.module.css";

export type ShopperView = "chat" | "explorer" | "compare" | "offers" | "orders" | "watchlist";
export { styles as shopperStyles };

// `name` labels the sidebar and the page; `tab` is the short phone tab label.
const destinations = [
  { key: "chat", name: "Ask Pot", tab: "Chat", icon: MessageCircle },
  { key: "explorer", name: "Card explorer", tab: "Explore", icon: GalleryVerticalEnd },
  { key: "compare", name: "Compare cards", tab: "Compare", icon: ChartNoAxesCombined },
  { key: "offers", name: "Seller offers", tab: "Offers", icon: Tag },
  { key: "orders", name: "Orders", tab: "Orders", icon: ReceiptText },
] as const;

// With the card hub on, the shopper has three jobs: find a card and its offers,
// watch it, and follow what was ordered. The research pages stay one tap away
// under the tools, never removed.
const hubSections = [
  { key: "chat", name: "Find", tab: "Find", icon: Search },
  { key: "watchlist", name: "Watchlist", tab: "Watchlist", icon: Bell },
  { key: "orders", name: "Orders", tab: "Orders", icon: ShoppingBag },
] as const;
const hubMore = destinations.filter(item => item.key === "explorer" || item.key === "compare" || item.key === "offers");

type Destination = { key: ShopperView; name: string; tab: string; icon: typeof Search };
export function shellSections(cardHub: boolean): { main: readonly Destination[]; more: readonly Destination[] } {
  return cardHub ? { main: hubSections, more: hubMore } : { main: destinations, more: [] };
}

type ShellProps = {
  view: ShopperView;
  onNavigate: (view: ShopperView) => void;
  onNewChat: () => void;
  onHistory: () => void;
  onShortlist: () => void;
  // The saved-cards panel is the Watchlist when the card hub is on.
  shortlistLabel?: string;
  onPreferences: () => void;
  // Find, Watchlist and Orders as the sections; the Watchlist is a page, not a sheet.
  cardHub?: boolean;
  busy?: boolean;
  children: ReactNode;
};

function Brand({ onClick }: { onClick: () => void }) {
  return <button type="button" className={styles.brand} aria-label="Pot home" onClick={onClick}>
    <span className={styles.mark} aria-hidden="true">P</span><span className={styles.word}>Pot</span>
  </button>;
}

export default function ShopperShell({
  view, onNavigate, onNewChat, onHistory, onShortlist, onPreferences, busy = false, children, shortlistLabel = "Shortlist", cardHub = false,
}: ShellProps) {
  const { main: sections, more } = shellSections(cardHub);
  const drawer = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const priorView = useRef(view);
  const drawerId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const active = [...sections, ...more].find((item) => item.key === view) ?? sections[0];

  useEffect(() => {
    if (view !== priorView.current) {
      priorView.current = view;
      heading.current?.focus({ preventScroll: true });
    }
  }, [view]);

  useEffect(() => {
    const compact = window.matchMedia("(max-width: 820px)");
    function resize() {
      if (!compact.matches && drawer.current?.open) drawer.current.close();
    }
    compact.addEventListener("change", resize);
    return () => compact.removeEventListener("change", resize);
  }, []);

  function act(callback: () => void) {
    if (drawer.current?.open) drawer.current.close();
    callback();
  }

  const tools = <>
    {more.map(({ key, name, icon: Icon }) => (
      <button type="button" key={key} aria-current={key === view ? "page" : undefined} onClick={() => act(() => onNavigate(key))}><Icon size={17} aria-hidden="true"/>{name}</button>
    ))}
    {!cardHub && <button type="button" disabled={busy} onClick={() => act(onShortlist)}><Bookmark size={17} aria-hidden="true"/>{shortlistLabel}</button>}
    <button type="button" disabled={busy} onClick={() => act(onHistory)}><History size={17} aria-hidden="true"/>Conversation history</button>
    <button type="button" disabled={busy} onClick={() => act(onPreferences)}><Settings2 size={17} aria-hidden="true"/>Shopping preferences</button>
    {/* Email sign-in lives in the entry, which serves this page. */}
    <button type="button" disabled={busy} onClick={() => act(() => window.location.assign("/auth/sign-out"))}><LogOut size={17} aria-hidden="true"/>Sign out</button>
  </>;

  return <div className={styles.shell} data-pot-shopper="">
    <aside className={styles.rail} aria-label="Pot navigation">
      <div className={styles.brandRow}><Brand onClick={() => onNavigate("chat")}/></div>
      <button type="button" className={styles.newChat} onClick={onNewChat} disabled={busy}>
        <Plus size={16} aria-hidden="true"/> New chat
      </button>
      <nav className={styles.nav} aria-label="Shopper workspace">
        {sections.map(({ key, name, icon: Icon }) => (
          <button type="button" key={key} aria-current={key === view ? "page" : undefined} onClick={() => onNavigate(key)}>
            <Icon size={17} aria-hidden="true"/>{name}
          </button>
        ))}
      </nav>
      <div className={styles.railTools}>{tools}</div>
    </aside>
    <dialog ref={drawer} id={drawerId} className={styles.drawer} aria-label="More from Pot"
      onClose={() => setMenuOpen(false)}
      onClick={(e) => {
        if (e.target === e.currentTarget && e.clientY < e.currentTarget.getBoundingClientRect().top) e.currentTarget.close();
      }}>
      <div className={styles.drawerBody}>
        <div className={styles.drawerHead}>
          <span>More</span>
          <button type="button" className={styles.close} aria-label="Close menu" onClick={() => drawer.current?.close()}><X size={20}/></button>
        </div>
        <div className={styles.drawerTools}>{tools}</div>
      </div>
    </dialog>
    <div className={styles.stage}>
      <header className={styles.top} data-chat={view === "chat"}>
        <span className={styles.topBrand}><Brand onClick={() => onNavigate("chat")}/></span>
        {/* Each page shows its own title; the bar keeps one focusable heading for screen readers. */}
        <h1 ref={heading} tabIndex={-1} className={styles.srOnly}>{active.name}</h1>
        <div className={styles.topTools}>
          {view === "chat" && !cardHub && <button type="button" className={styles.iconTool} aria-label={shortlistLabel} title={shortlistLabel} onClick={onShortlist} disabled={busy}>
            <Bookmark size={18} aria-hidden="true"/>
          </button>}
          <button type="button" className={styles.mobileTool} aria-label="More" aria-haspopup="dialog" aria-controls={drawerId} aria-expanded={menuOpen}
            onClick={() => {drawer.current?.showModal(); setMenuOpen(true);}}>
            <MoreHorizontal size={20} aria-hidden="true"/>
          </button>
          <button type="button" className={styles.mobileTool} aria-label="Start a new chat" disabled={busy} onClick={onNewChat}><SquarePen size={18} aria-hidden="true"/></button>
        </div>
      </header>
      <main className={styles.main} data-view={view} aria-label={active.name}>{children}</main>
      <nav className={styles.tabs} aria-label="Shopper sections">
        {sections.map(({ key, tab, icon: Icon }) => (
          <button type="button" key={key} aria-current={key === view ? "page" : undefined} onClick={() => onNavigate(key)}>
            <Icon size={20} aria-hidden="true"/><span>{tab}</span>
          </button>
        ))}
      </nav>
    </div>
  </div>;
}

export function ShopperWelcome({ examples, disabled, children }: {
  examples: { label: string; run: () => void }[];
  disabled: boolean;
  children: ReactNode;
}) {
  return <section className={styles.welcome} aria-labelledby="pot-welcome-title">
    <span className={styles.welcomeMark} aria-hidden="true">P</span>
    <h2 id="pot-welcome-title">What’s on your wantlist?</h2>
    <p className={styles.welcomeLead}>Name a card, a grade or a budget, and Pot compares sellers for you.</p>
    <div className={styles.prompts}>
      {children}
      <div className={styles.examples} role="group" aria-label="Example searches">
        {examples.map(example => (
          <button type="button" key={example.label} disabled={disabled} onClick={example.run}>
            {example.label}
          </button>
        ))}
      </div>
    </div>
  </section>;
}
