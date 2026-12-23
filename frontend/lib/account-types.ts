// Canonical account types live in the DB (the `accounts.type` CHECK constraint).
// The original mock used looser display names ('checking', 'invest'); the domain
// model merges checking into savings, so the editable set is the canonical one.

export const ACCOUNT_TYPE_VALUES = ['savings', 'credit_card', 'investment', 'cash', 'fx', 'virtual'] as const;
export type AccountType = (typeof ACCOUNT_TYPE_VALUES)[number];

/** The ones to pick in the account form. Their names: `useAccountTypeLabel`. */
export const PICKABLE_ACCOUNT_TYPES = ['savings', 'credit_card', 'investment', 'cash'] as const satisfies readonly AccountType[];

export const isAccountType = (t: string): t is AccountType =>
  (ACCOUNT_TYPE_VALUES as readonly string[]).includes(t);
