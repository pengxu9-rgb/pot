"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Card } from "@/lib/pokemon/types";
import { pokemonApi as api } from "../../pokemonClient";
import type { Detail } from "./LiveCollector";
import type { ReferenceRead } from "./ReferenceArtwork";

type ArtworkRead = { detail: Detail } | { error: string };
type ArtworkBatch = { schema: string; rows: { card_id: string; detail: Detail | null }[] };
export const CurrentDetails = createContext<{
  reads: Map<string, ArtworkRead>;
  referenceReads: Map<string,ReferenceRead>;
  cards: Detail[];
  retry: (id: string, failedImage?: Detail["media_evidence"]) => void;
  requested: Set<string>;
} | null>(null);
const artworkReadError = "Card artwork details could not be loaded.";

export function CurrentCards({
  cards,
  children,
}: {
  cards: Card[];
  children: ReactNode;
}) {
  const key = JSON.stringify([...new Set(cards.map((c) => c.card_id))]);
  const [state, setState] = useState<{ key: string; reads: Map<string, ArtworkRead> }>({ key: "", reads: new Map() });
  const parent = useContext(CurrentDetails);
  const [localReferences] = useState(()=>new Map<string,ReferenceRead>());
  const referenceReads = parent?.referenceReads ?? localReferences;
  const active = useRef<{ key: string; controller: AbortController; retrying: Set<string> } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const ids: string[] = JSON.parse(key);
    active.current = { key, controller, retrying: new Set() };
    setState({ key, reads: new Map() });
    if (ids.length) {
      api<ArtworkBatch>("catalog/card", { artwork_card_ids: ids }, controller.signal)
        .then((batch) => {
          if (batch?.schema !== "pokemon.artwork-details.v1" || !Array.isArray(batch.rows) ||
              batch.rows.length !== ids.length)
            throw new Error(artworkReadError);
          const reads = new Map<string, ArtworkRead>();
          batch.rows.forEach((row, i) => {
            const id = ids[i];
            // A missing or mismatched row can never lend its image to a neighbor.
            reads.set(id, row?.card_id === id && row.detail?.card?.card_id === id
              ? { detail: row.detail } : { error: artworkReadError });
          });
          if (!controller.signal.aborted) setState({ key, reads });
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            setState({ key, reads: new Map(ids.map(id => [id, { error: error instanceof Error ? error.message : artworkReadError }])) });
        });
    }
    return () => { controller.abort(); };
  }, [key]);
  const reads = state.key === key ? state.reads : new Map<string, ArtworkRead>();
  const retry = async (id: string, failedImage?: Detail["media_evidence"]) => {
    const run = active.current;
    const read = reads.get(id);
    if (!run || run.key !== key || run.controller.signal.aborted ||
        run.retrying.has(id) || !read) return;
    if ("detail" in read) {
      const media = read.detail.media_evidence;
      if (!failedImage || !media?.current_endpoint || read.detail.source_scan_hold ||
          read.detail.card.variant_dimension_hold || media.event_id !== failedImage.event_id ||
          media.image_sha256 !== failedImage.image_sha256 || media.identity_sha256 !== failedImage.identity_sha256) return;
    }
    run.retrying.add(id);
    const update = (result?: ArtworkRead) => {
      if (run.controller.signal.aborted) return;
      setState(previous => {
        if (previous.key !== key || run.controller.signal.aborted) return previous;
        const next = new Map(previous.reads);
        if (result) next.set(id, result);
        else next.delete(id);
        return { key, reads: next };
      });
    };
    update();
    try {
      const detail = await api<Detail>("catalog/card", { card_id: id }, run.controller.signal);
      if (detail?.card?.card_id !== id) throw new Error(artworkReadError);
      update({ detail });
    } catch (error) {
      update({ error: error instanceof Error ? error.message : artworkReadError });
    } finally {
      run.retrying.delete(id);
    }
  };
  const current = Array.from(reads.values()).flatMap(row => "detail" in row ? [row.detail] : []);
  return (
    <CurrentDetails.Provider value={{ cards: current, reads, referenceReads, retry, requested: new Set(cards.map(c => c.card_id)) }}>
      {children}
    </CurrentDetails.Provider>
  );
}
export function ArtworkReadFailure({ retry }: { retry: () => void }) {
  return <div role="status">{artworkReadError}{" "}
    <button type="button" onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      retry();
    }}>Retry artwork</button>
  </div>;
}
