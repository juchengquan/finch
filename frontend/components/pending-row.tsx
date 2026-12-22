'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Chev, Check, Search, X } from '@/components/icons';
import { TransactionRow } from '@/components/transaction-row';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/list-card';
import { useLookups } from '@/components/use-lookups';
import { useFinanceStore } from '@/lib/store';
import { useMerchantPicker, type MerchantResolution } from '@/components/merchant-picker-dialog';
import { matchCounterparty, type CatalogEntry, type Match, type MatchCandidate } from '@/lib/matcher/counterparty';
import { cn } from '@/lib/utils';

import type { Tx } from '@/lib/store';

interface PendingRowProps {
  tx: Tx;
  /** When true, no Confirm/Verify actions render — used in a read-only preview. */
  readOnly?: boolean;
}

export type PendingListItem =
  | { kind: 'single'; key: string; tx: Tx }
  | { kind: 'transfer'; key: string; legs: Tx[] };

/** Group a transfer entry's account legs into one pending row; non-transfer
 *  rows stay one item each. Input order is preserved. */
export function groupPendingItems(txns: Tx[]): PendingListItem[] {
  const order: Array<{ kind: 'single'; tx: Tx } | { kind: 'transfer'; key: string }> = [];
  const groups = new Map<string, Tx[]>();
  for (const tx of txns) {
    if (tx.kind === 'transfer') {
      const key = tx.entryId ?? tx.transferGroupId ?? tx.id;
      let legs = groups.get(key);
      if (!legs) {
        legs = [];
        groups.set(key, legs);
        order.push({ kind: 'transfer', key });
      }
      legs.push(tx);
    } else {
      order.push({ kind: 'single', tx });
    }
  }
  return order.map((o) => (o.kind === 'single'
    ? { kind: 'single' as const, key: o.tx.id, tx: o.tx }
    : { kind: 'transfer' as const, key: `transfer:${o.key}`, legs: groups.get(o.key)! }));
}

/** A pending transfer entry rendered once for both of its account legs.
 *  Confirming is a plain status flip — no merchant matching or description
 *  rewrite. */
export function PendingTransferRow({ legs }: { legs: Tx[] }) {
  const { acctById } = useLookups();
  const confirmPending = useFinanceStore((s) => s.confirmPending);
  const cancelPending = useFinanceStore((s) => s.cancelPending);
  const t = useTranslations('pendingRow');
  const out = legs.find((l) => l.amount < 0) ?? legs[0];
  const inn = legs.find((l) => l.amount > 0);
  const fromName = acctById(out.account).name || out.account;
  const toName = inn ? (acctById(inn.account).name || inn.account) : '';
  const title = toName ? `${fromName} → ${toName}` : fromName;

  const handleConfirm = () => {
    confirmPending(out.id);
    toast.success(t('toasts.transferConfirmed'));
  };
  const handleCancel = () => {
    cancelPending(out.id);
    toast(t('toasts.voided', { merchant: title }));
  };

  return (
    <Card className="mb-3 p-0">
      {/* Either leg describes the entry; the title names both accounts. */}
      <TransactionRow tx={out} title={title} readOnly lines={2} />
      <div className="flex gap-2 px-4 pt-1 pb-4">
        <Button variant="outline" className="flex-1 md:flex-none md:px-8" onClick={handleConfirm}>
          <Check size={14} />
          {t('confirm.default')}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground rounded-full"
          aria-label={t('cancelAria')}
          onClick={handleCancel}
        >
          <X size={16} />
        </Button>
      </div>
    </Card>
  );
}

/**
 * A single pending row with merchant verification baked in.
 *
 *   - `match.kind === 'verified'`      → row renders the canonical name
 *                                        in a green chip; Confirm is one tap.
 *   - `match.kind === 'unverified'`    → yellow UNVERIFIED tag; Confirm also
 *                                        verifies the counterparty.
 *   - `match.kind === 'ambiguous'`     → chip group with top 3 candidates;
 *                                        user picks one before Confirm.
 *   - `match.kind === 'none'`          → "Save as: [input]" inline with a
 *                                        clean default name; Confirm is
 *                                        disabled until the name is non-empty.
 */
export function PendingRow({ tx, readOnly = false }: PendingRowProps) {
  const { acctById } = useLookups();
  const counterparties = useFinanceStore((s) => s.counterparties);
  const confirmPendingWithMatch = useFinanceStore((s) => s.confirmPendingWithMatch);
  const cancelPending = useFinanceStore((s) => s.cancelPending);
  const { openMerchantPicker } = useMerchantPicker();
  const t = useTranslations('pendingRow');

  // Project the store's `counterparties` into the matcher's shape. We re-run
  // the matcher only when the raw merchant or the catalog changes — the rest
  // of the row re-renders on every keystroke of unrelated inputs, but the
  // matcher doesn't re-evaluate.
  const catalog: CatalogEntry[] = useMemo(
    () => counterparties.map((c) => ({ id: c.id, name: c.name, verified: c.verified })),
    [counterparties],
  );
  const match = useMemo(() => matchCounterparty(tx.merchant, catalog), [tx.merchant, catalog]);

  // User-overridden merchant resolution (set when the user picks something
  // other than the matcher's top suggestion). Stored as local state per row.
  const [override, setOverride] = useState<MerchantResolution | null>(null);
  const resolution: MerchantResolution | null = override ?? defaultResolution(match);

  // For 'none', track the user-edited name (the suggested default is
  // pre-filled).
  const [newName, setNewName] = useState<string>(() => {
    if (match.kind === 'none') return match.suggestedName;
    return '';
  });

  const acct = acctById(tx.account);

  const resLabel = (r: MerchantResolution, raw: string): string => {
    if (r.kind === 'new') return t('resolutionLabel.savedAs', { name: r.name });
    if (r.name === raw) return t('resolutionLabel.confirmed');
    return t('resolutionLabel.linkedTo', { name: r.name });
  };

  const handleConfirm = () => {
    const resolved = pendingConfirmResolution(match, override, newName);
    if (!resolved) {
      toast.error(t('errors.pickOrName'));
      return;
    }
    confirmPendingWithMatch(tx.id, resolved);
    toast.success(t('toasts.confirmed', { account: acct?.name ?? '', label: resLabel(resolved, tx.merchant) }));
  };

  const handleCancel = () => {
    cancelPending(tx.id);
    toast(t('toasts.voided', { merchant: tx.merchant }));
  };

  const handlePick = (seedQuery: string) => {
    openMerchantPicker(seedQuery, (res) => {
      if (res) setOverride(res);
    });
  };

  return (
    <Card className="mb-3 p-0">
      <TransactionRow tx={tx} readOnly showAccount="always" showForeign lines={2} />

      {!readOnly && (
        <div className="px-4 pb-3">
          <MerchantRow
            tx={tx}
            match={match}
            resolution={resolution}
            override={override}
            newName={newName}
            onNewNameChange={setNewName}
            onPick={handlePick}
            onSelectCandidate={(c) => setOverride({ kind: 'existing', id: c.id, name: c.name })}
            onClearOverride={() => setOverride(null)}
          />
        </div>
      )}

      {!readOnly && (
        <div className="flex gap-2 px-4 pt-1 pb-4">
          <Button variant="outline" className="flex-1 md:flex-none md:px-8" onClick={handleConfirm} disabled={!canConfirm(match, resolution, newName)}>
            <Check size={14} />
            {t(`confirm.${confirmLabelKey(match, resolution)}`)}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground rounded-full"
            aria-label={t('cancelAria')}
            onClick={handleCancel}
          >
            <X size={16} />
          </Button>
        </div>
      )}
    </Card>
  );
}

interface MerchantRowProps {
  tx: Tx;
  match: Match;
  resolution: MerchantResolution | null;
  /** The user's explicit pick, when they made one (candidate chip, Other… picker). */
  override: MerchantResolution | null;
  newName: string;
  onNewNameChange: (s: string) => void;
  onPick: (seed: string) => void;
  onSelectCandidate: (c: MatchCandidate) => void;
  onClearOverride: () => void;
}

function MerchantRow({ tx, match, resolution, override, newName, onNewNameChange, onPick, onSelectCandidate, onClearOverride }: MerchantRowProps) {
  const t = useTranslations('pendingRow');
  // An explicit pick (a chip, or an existing/new merchant chosen through
  // Other…) is always shown — including on an ambiguous row where the pick is
  // not one of the candidate chips. Otherwise a single verified/unverified
  // match shows its chip, and an ambiguous match shows its candidate chips.
  const shown = override ?? (match.kind !== 'ambiguous' ? resolution : null);
  if (shown) {
    return (
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground text-[13px]">{t('merchantLabel')}</span>
        <button
          type="button"
          onClick={() => onPick(shown.kind === 'new' ? shown.name : tx.merchant)}
          className="border-success/30 bg-success/10 text-success inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
        >
          {shown.name}
          <Chev size={10} className="-rotate-180" />
        </button>
        <button
          type="button"
          onClick={onClearOverride}
          aria-label={t('clearOverride')}
          className="text-muted-foreground hover:text-foreground ml-1 p-1"
        >
          <X size={11} />
        </button>
      </div>
    );
  }

  if (match.kind === 'verified') {
    return (
      <div className="flex items-center gap-1.5">
        <span className="text-muted-foreground text-[13px]">{t('merchantLabel')}</span>
        <button
          type="button"
          onClick={() => onPick(tx.merchant)}
          className="border-success/30 bg-success/10 text-success inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
        >
          <Check size={10} strokeWidth={2.5} />
          {match.candidate.name}
          <Chev size={10} className="-rotate-180" />
        </button>
      </div>
    );
  }

  if (match.kind === 'unverified') {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground text-[13px]">{t('merchantLabel')}</span>
        <button
          type="button"
          onClick={() => onPick(tx.merchant)}
          className="border-warning/40 bg-warning/10 text-warning inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
        >
          {match.candidate.name}
          <span className="border-warning/40 rounded border px-1 text-[10px]">
            {t('unverified')}
          </span>
          <Chev size={10} className="-rotate-180" />
        </button>
      </div>
    );
  }

  if (match.kind === 'ambiguous') {
    const selectedId = resolution?.kind === 'existing' ? resolution.id : null;
    return (
      <div className="flex flex-col gap-1.5">
        <div className="text-muted-foreground text-[13px]">{t('pickMerchant')}</div>
        <div className="flex flex-wrap gap-1.5">
          {match.candidates.map((c) => {
            const selected = selectedId === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectCandidate(c)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium',
                  selected
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-secondary text-foreground hover:border-foreground/30',
                )}
              >
                {c.name}
                {!c.verified && (
                  <span className="border-warning/40 text-warning rounded border px-1 text-[10px]">
                    {t('ambiguousUnknown')}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => onPick(tx.merchant)}
            className="border-border text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-1 text-xs"
          >
            <Search size={10} />
            {t('other')}
          </button>
        </div>
      </div>
    );
  }

  // match.kind === 'none' — inline name input.
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-muted-foreground text-[13px]">{t('saveAs')}</span>
      <input
        type="text"
        value={newName}
        onChange={(e) => onNewNameChange(e.target.value)}
        placeholder={t('saveAsPlaceholder')}
        aria-label={t('saveAsAria')}
        className="bg-secondary text-foreground placeholder:text-muted-foreground focus-ring h-7 min-w-0 flex-1 rounded-md border-0 px-2.5 text-xs outline-none"
      />
    </div>
  );
}

// --- helpers ---

/** The resolution the row will confirm with, or null while it is not ready.
 *  A verified/unverified match resolves to its candidate; an ambiguous match
 *  starts at the top candidate and a clicked chip overrides it; a no-match row
 *  confirms as a new merchant from the typed name. */
export function pendingConfirmResolution(
  match: Match,
  override: MerchantResolution | null,
  newName: string,
): MerchantResolution | null {
  if (override) return override;
  const fallback = defaultResolution(match);
  if (fallback) return fallback;
  if (match.kind === 'none') {
    const name = newName.trim();
    if (name) return { kind: 'new', name };
  }
  return null;
}

function defaultResolution(match: Match): MerchantResolution | null {
  if (match.kind === 'verified' || match.kind === 'unverified') {
    return { kind: 'existing', id: match.candidate.id, name: match.candidate.name };
  }
  if (match.kind === 'ambiguous') {
    // Pre-select the top candidate so Confirm works immediately; the candidate
    // chips stay visible and clicking one switches the resolution to it.
    const top = match.candidates[0];
    if (top) return { kind: 'existing', id: top.id, name: top.name };
  }
  return null;
}

function canConfirm(match: Match, resolution: MerchantResolution | null, newName: string): boolean {
  return pendingConfirmResolution(match, resolution, newName) !== null;
}

function confirmLabelKey(match: Match, resolution: MerchantResolution | null): 'verify' | 'create' | 'default' {
  if (match.kind === 'unverified' && resolution?.kind === 'existing') return 'verify';
  if (match.kind === 'none') return 'create';
  return 'default';
}
