import type {Handoff, Offer} from "@/lib/pokemon/commerceTypes";

export type ShopifyChoiceReference = {
  choice_id: string;
  version: number;
  conversation_id: string;
  card_id: string;
  product_id: string;
  variant_id: string;
  merchant_id: string;
  fingerprint: string;
  candidate_fingerprint: string | null;
  observed_at: string;
  selected_at: string;
  expires_at: string;
  retention_expires_at: string;
};

export type ShopifyChoiceStatus = "empty" | "needs_recheck" | "selected" |
  "needs_confirmation" | "expired" | "direct_ready" | "direct_unavailable" |
  "bns_unavailable" | "bns_manual";

export type ShopifyChoiceResponse = {
  schema: "pokemon.shopify-choice.v1";
  status: ShopifyChoiceStatus;
  version: number;
  busy: boolean;
  choice: ShopifyChoiceReference | null;
  offer?: Offer;
  warnings?: string[];
  direct?: {status: "ready" | "unavailable"; checkout_url: string | null};
  bns?: {status: "manual" | "unavailable"; message: string; code: string;
    handoff?: Handoff & {destination?: ShopifyChoiceDestination}; entry_url?: string | null};
};

export type ShopifyChoiceDestination = {country: string; state?: string};
