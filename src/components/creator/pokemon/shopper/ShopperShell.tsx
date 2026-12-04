"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Bookmark, ChartNoAxesCombined, GalleryVerticalEnd, History, Menu,
  MessageCircle, Plus, ReceiptText, Settings2, SquarePen, Tag, X,
} from "lucide-react";
import styles from "./ShopperShell.module.css";

export type ShopperView = "chat" | "explorer" | "compare" | "offers" | "orders";
export { styles as shopperStyles };

const destinations = [
  { key: "chat", name: "Ask Pot", icon: MessageCircle },
  { key: "explorer", name: "Card explorer", icon: GalleryVerticalEnd },
  { key: "compare", name: "Compare cards", icon: ChartNoAxesCombined },
  { key: "offers", name: "Seller offers", icon: Tag },
  { key: "orders", name: "Orders", icon: ReceiptText },
] as const;

type ShellProps = {
  view: ShopperView;
  onNavigate: (view: ShopperView) => void;
  onNewChat: () => void;
  onHistory: () => void;
  onShortlist: () => void;
  onPreferences: () => void;
  busy?: boolean;
  children: ReactNode;
};

export default function ShopperShell({
  view, onNavigate, onNewChat, onHistory, onShortlist, onPreferences, busy = false, children,
}: ShellProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const priorView = useRef(view);
  const drawerId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const active = destinations.find((item) => item.key === view)!;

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

  function navigation(inDrawer: boolean) {
    return <>
      <div className={styles.brandRow}>
        <button className={styles.brand} aria-label="Ask Pot home" onClick={() => act(() => onNavigate("chat"))}>
          pot<span>.</span>
        </button>
        {inDrawer && <button className={styles.close} aria-label="Close menu" onClick={() => drawer.current?.close()}><X size={20}/></button>}
      </div>
      <button type="button" className={styles.newChat} onClick={() => act(onNewChat)} disabled={busy}>
        <SquarePen size={17}/> New chat <Plus size={15}/>
      </button>
      <nav className={styles.nav} aria-label="Shopper workspace">
        {destinations.map(({ key, name, icon: Icon }) => (
          <button type="button" key={key} aria-current={key === view ? "page" : undefined} onClick={() => act(() => onNavigate(key))}>
            <Icon size={18} aria-hidden="true"/>{name}
          </button>
        ))}
      </nav>
      <div className={styles.railTools}>
        <button type="button" disabled={busy} onClick={() => act(onHistory)}><History size={17}/>Conversation history</button>
        <button type="button" disabled={busy} onClick={() => act(onPreferences)}><Settings2 size={17}/>Shopping preferences</button>
      </div>
    </>;
  }

  return <div className={styles.shell} data-pot-shopper="">
    <aside className={styles.rail} aria-label="Pot navigation">{navigation(false)}</aside>
    <dialog ref={drawer} id={drawerId} className={styles.drawer} aria-label="Pot navigation"
      onClose={() => setMenuOpen(false)}
      onClick={(e) => {
        if (e.target === e.currentTarget && e.clientX >= e.currentTarget.getBoundingClientRect().right) e.currentTarget.close();
      }}>
      <div className={styles.drawerBody}>{navigation(true)}</div>
    </dialog>
    <div className={styles.stage}>
      <header className={styles.top} data-chat={view === "chat"}>
        <button type="button" className={styles.mobileTool} aria-label="Open navigation" aria-controls={drawerId} aria-expanded={menuOpen}
          onClick={() => {drawer.current?.showModal(); setMenuOpen(true);}}>
          <Menu size={20}/>
        </button>
        <h1 ref={heading} tabIndex={-1} className={view === "chat" ? undefined : styles.srOnly}>{active.name}</h1>
        {view === "chat" && <button type="button" className={styles.shortlist} aria-label="Shortlist" title="Shortlist" onClick={onShortlist} disabled={busy}>
          <Bookmark size={17} aria-hidden="true"/>
        </button>}
        <button type="button" className={styles.mobileTool} aria-label="Start a new chat" disabled={busy} onClick={onNewChat}><SquarePen size={18}/></button>
      </header>
      <main className={styles.main} data-view={view} aria-label={active.name}>{children}</main>
    </div>
  </div>;
}

export function ShopperWelcome({ examples, disabled, children }: {
  examples: { label: string; run: () => void }[];
  disabled: boolean;
  children: ReactNode;
}) {
  return <section className={styles.welcome} aria-labelledby="pot-welcome-title">
    <h2 id="pot-welcome-title">What’s on your wantlist?</h2>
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
