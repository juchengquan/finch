// shared/types/holdings.ts — a holding as the server projects it, and the inputs that make or
// change one.

export interface Holding {
  id: string;
  ledgerId: string;
  accountId: string;
  symbol: string;
  name: string | null;
  shares: number;
  /** Total amount paid in `currency`. Per-share average = costBasis / shares. */
  costBasis: number;
  currency: string;
  /** Last price the user logged (per share, in `currency`). Null until set. */
  lastPrice: number | null;
  /** YYYY-MM-DD the lastPrice was effective on. Null until set. */
  lastPriceDate: string | null;
  notes: string | null;
}

export interface NewHolding {
  id: string;
  ledgerId: string;
  accountId: string;
  symbol: string;
  name?: string | null;
  shares: number;
  costBasis: number;
  /** Defaults to the account's currency when omitted. */
  currency?: string | null;
  /** Optional initial price; pair with lastPriceDate when provided. */
  lastPrice?: number | null;
  lastPriceDate?: string | null;
  notes?: string | null;
}

export interface HoldingPatch {
  symbol?: string;
  name?: string | null;
  shares?: number;
  costBasis?: number;
  notes?: string | null;
}
