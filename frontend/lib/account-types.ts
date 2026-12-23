// Canonical account types live in the DB (the `accounts.type` CHECK constraint).
// The original mock used looser display names ('checking', 'invest'); the domain
// model merges checking into savings, so the editable set is the canonical one.

export const ACCOUNT_TYPE_VALUES = ['savings', 'credit_card', 'investment', 'cash', 'fx', 'virtual'] as const;
export type AccountType = (typeof ACCOUNT_TYPE_VALUES)[number];

/** The ones to pick from in the account form. A type's name is `accounts.types.<type>`
 *  (`useAccountTypeName`). */
export const PICKABLE_ACCOUNT_TYPES: readonly AccountType[] = ['savings', 'credit_card', 'investment', 'cash'];

export const isAccountType = (t: string): t is AccountType =>
  (ACCOUNT_TYPE_VALUES as readonly string[]).includes(t);
