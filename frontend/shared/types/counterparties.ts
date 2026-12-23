// shared/types/counterparties.ts — a merchant (counterparty) as the server projects it, and the inputs that make or
// change one.

export interface Counterparty {
  id: string;
  name: string;
  verified: boolean;
}

export interface NewCounterparty {
  id: string;
  name: string;
}

export interface CounterpartyPatch {
  name?: string;
}
