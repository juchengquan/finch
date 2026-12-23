// What the user is told when finch won't open or import a ledger
// (plans/2026-12-15-contract-and-versions-design.md §2.3, §2.4). Each refusal
// is an I18nError: its code is the message key in shared/messages/*.json, its English
// fallback is the same sentence, and `status` is the HTTP status the API
// answers with (backend/api-error.ts). Every sentence says that nothing in the
// ledger has been changed, because nothing has.

import { I18nError } from '@/shared/i18n-error';
import type { Admission, Probe } from './version-probe';

/** The refusals `admit` can give (version-probe.ts). */
export type RefusalReason = Exclude<Admission, { admit: true }>['refuse'];

/** English text for each code; shared/messages/en.json carries the same sentences. */
export const REFUSAL_ENGLISH = {
  'error.ledgerRefused.needsNewerApp':
    'This ledger was saved by a newer version of finch. Update finch to open it. Nothing in it has been changed.',
  'error.ledgerRefused.unreadable':
    "finch can't read this ledger safely, so it hasn't opened it. Nothing in it has been changed.",
  'error.ledgerRefused.predatesDoubleEntry':
    "This ledger is from an early version of finch that this version can't open. Nothing in it has been changed.",
  'error.ledgerRefused.interruptedImport':
    "An import into this ledger was interrupted, and finch can't tell which receipts belong to it, so it hasn't opened it. Nothing in it has been changed.",
  'error.ledgerBusy': 'finch is busy with this ledger. Try again in a moment. Nothing in it has been changed.',
  'error.importRefused.needsNewerApp':
    "This backup was saved by a newer version of finch. Update finch to import it. Your ledger hasn't been replaced. Nothing in it has been changed.",
  'error.importRefused.noLedger':
    "This file has no ledger in it. Your ledger hasn't been replaced. Nothing in it has been changed.",
  'error.importRefused.unreadable':
    "finch can't read the ledger in this file safely, so it hasn't imported it. Your ledger hasn't been replaced. Nothing in it has been changed.",
  'error.importRefused.predatesDoubleEntry':
    "This backup is from an early version of finch that this version can't import. Your ledger hasn't been replaced. Nothing in it has been changed.",
  'error.importRefused.busy':
    "finch is busy with this ledger. Try again in a moment. Your ledger hasn't been replaced. Nothing in it has been changed.",
} as const;

export type RefusalCode = keyof typeof REFUSAL_ENGLISH;

/** The one refusal that doesn't say nothing changed, because something did: a
 *  ledger held after an older finch changed it has had the recovery's
 *  re-converge and re-derive written to it (design §2.6.2 step 5). Open
 *  question 12 (c), as the owner chose it; shared/messages/en.json has it with a plural. */
export const LOWERED_HELD_CODE = 'error.ledgerRefused.loweredHeld';
export const loweredHeldEnglish = (count: number): string =>
  `An older version of finch changed this ledger, and finch found ${count} new problem${count === 1 ? '' : 's'}. ` +
  'Upgrade anyway (finch keeps a copy first), restore a backup, or export a copy to keep it.';

/** The live ledger can't be read safely by this build, so it isn't opened.
 *  Cached by getServerDb until an import or restore replaces the file. */
export class LedgerRefusedError extends I18nError {
  readonly status = 409;
  /** `interruptedImport`: a swap a crash interrupted left receipts finch
   *  can't assign (swap-marker.ts, AmbiguousSwapError). `loweredHeld`: an
   *  older finch changed the ledger, and the check found problems that weren't
   *  on record, with an upgrade waiting (design §2.6.2 step 5, Q12 c). */
  readonly reason: Exclude<RefusalReason, 'noLedger' | 'busy'> | 'interruptedImport' | 'loweredHeld';
  /** What the probe found: an as-is export picks its pack format from it. */
  readonly probe: Probe;
  constructor(reason: LedgerRefusedError['reason'], probe: Probe, floor?: string, params: Record<string, number> = {}) {
    const code: RefusalCode | typeof LOWERED_HELD_CODE =
      reason === 'needsNewerApp'
        ? 'error.ledgerRefused.needsNewerApp'
        : reason === 'predatesDoubleEntry'
          ? 'error.ledgerRefused.predatesDoubleEntry'
          : reason === 'interruptedImport'
            ? 'error.ledgerRefused.interruptedImport'
            : reason === 'loweredHeld'
              ? LOWERED_HELD_CODE
              : 'error.ledgerRefused.unreadable';
    super(
      code,
      { ...(floor ? { floor } : {}), ...params },
      code === LOWERED_HELD_CODE ? loweredHeldEnglish(Number(params.count ?? 0)) : REFUSAL_ENGLISH[code],
    );
    this.name = 'LedgerRefusedError';
    this.reason = reason;
    this.probe = probe;
  }
}

/** The program is stopping: this work waited for the ledger and never started.
 *  The ledger is closed once the work in progress is done. */
export class ShuttingDownError extends I18nError {
  readonly status = 503;
  constructor() {
    super('error.shuttingDown', {}, 'finch is stopping. Nothing waiting was done; try again once it is back.');
    this.name = 'ShuttingDownError';
  }
}

/** Another connection held the live file past the probe's busy timeout. Not
 *  cached: the next request tries again. */
export class LedgerBusyError extends I18nError {
  readonly status = 503;
  constructor() {
    super('error.ledgerBusy', {}, REFUSAL_ENGLISH['error.ledgerBusy']);
    this.name = 'LedgerBusyError';
  }
}

/** A file offered for import or restore that this build won't take. The live
 *  ledger is left as it was, and the staged copy is deleted. */
export class ImportRefusedError extends I18nError {
  readonly status = 400;
  readonly reason: RefusalReason;
  constructor(reason: RefusalReason, floor?: string) {
    const code: RefusalCode =
      reason === 'unreadableVersion' ? 'error.importRefused.unreadable' : `error.importRefused.${reason}`;
    super(code, floor ? { floor } : {}, REFUSAL_ENGLISH[code]);
    this.name = 'ImportRefusedError';
    this.reason = reason;
  }
}

/** Input the server refuses before it says anything about the live ledger: a
 *  file that isn't a Finch ledger, a malformed pack, a backup name that doesn't
 *  exist. Routes answer these verbatim with a 4xx. Any other error is a fault:
 *  it is logged server-side and answered with a generic 500. */
export class InputRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputRefusal';
  }
}

/** Whether a route should return this error's own message to the user (an
 *  I18nError carries its own status and code; an InputRefusal is a 400). */
export function isKnownRefusal(err: unknown): err is Error {
  return err instanceof I18nError || err instanceof InputRefusal;
}

/** The overwrite warning (design §7.4, §7.5): the import would replace changes the
 *  file doesn't have. `count` is how many, when it can be known; it can't for a
 *  ledger from before the timeline step, or one an older build opened since.
 *  Nothing has been backed up, swapped or changed; the client asks, then sends
 *  the import again with confirmOverwrite. shared/messages/en.json has the same
 *  sentences, the first with a plural. */
export const OVERWRITE_CHANGES_CODE = 'error.importOverwrite.changes';
export const OVERWRITE_UNKNOWN_CODE = 'error.importOverwrite.unknown';
const NOT_REPLACED = "Your ledger hasn't been replaced yet. Nothing in it has been changed.";
export const overwriteEnglish = (count: number | null): string =>
  count === null
    ? `This ledger may have changes this backup doesn't have, and you'd lose them. ${NOT_REPLACED}`
    : `You'll lose ${count} change${count === 1 ? '' : 's'} made since this backup. ${NOT_REPLACED}`;

export class ImportOverwriteError extends I18nError {
  readonly status = 409;
  readonly count: number | null;
  constructor(count: number | null) {
    super(count === null ? OVERWRITE_UNKNOWN_CODE : OVERWRITE_CHANGES_CODE, count === null ? {} : { count }, overwriteEnglish(count));
    this.name = 'ImportOverwriteError';
    this.count = count;
  }
}

/** The error for a live file `admit` refused. */
export function liveRefusal(p: Probe, a: Exclude<Admission, { admit: true }>): LedgerRefusedError | LedgerBusyError {
  if (a.refuse === 'busy') return new LedgerBusyError();
  if (a.refuse === 'needsNewerApp') return new LedgerRefusedError('needsNewerApp', p, a.floor);
  if (a.refuse === 'predatesDoubleEntry') return new LedgerRefusedError('predatesDoubleEntry', p);
  // noLedger is never a live answer (a missing or empty live file is Fresh);
  // unreadableVersion covers every Malformed reason.
  return new LedgerRefusedError('unreadableVersion', p);
}

/** The error for an import `admit` refused. */
export function importRefusal(a: Exclude<Admission, { admit: true }>): ImportRefusedError {
  return new ImportRefusedError(a.refuse, a.refuse === 'needsNewerApp' ? a.floor : undefined);
}
