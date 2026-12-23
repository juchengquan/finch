// backend/db/domain/transfers/errors.ts — I18nError codes for the
// transfers domain. Imported by queries.ts and (in PR 4) by
// mutations.ts so a typo in a code becomes a tsc error, not a
// runtime miss.

export const TRANSFER_ERROR_CODES = {
  amountGt0: 'error.transfer.amountGt0',
  receivedGt0: 'error.transfer.receivedGt0',
  sameAccount: 'error.transfer.sameAccount',
  sameCurrencyMismatch: 'error.transfer.sameCurrencyMismatch',
  // Two accounts in one book is an ordinary transfer (a single balanced entry),
  // not a cross-ledger one.
  sameLedger: 'error.interledger.sameLedger',
  notInterledger: 'error.interledger.notInterledger',
  // Same code + namespace as TRANSACTION_ERROR_CODES.splitLegEdit — both stacks
  // keep updateTransaction's and updateTransfer's split-edit refusals under the
  // pre-existing 'entry' namespace (iOS mirrors this divergence: its two guards
  // both use 'error.tx.splitLegEdit').
  splitLegEdit: 'error.entry.splitLegEdit',
} as const;
