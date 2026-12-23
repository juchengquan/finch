'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { AccountTypeGlyph } from '@/components/account-type-glyph';
import { CategoryGlyph } from '@/components/category-glyph';
import { ChevD, Coins, Filter, Grid, Store, Tag, Wallet, type LucideIcon } from '@/components/icons';
import { MerchantGlyph } from '@/components/merchant-glyph';
import { useLookups } from '@/components/use-lookups';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import { Button } from '@/components/ui/button';
import { FormPickRow, RowNote, type FormTone } from '@/components/ui/form-row';
import { SearchPicker, type PickerOption } from '@/components/ui/search-picker';
import { categoryOptions } from '@/lib/category-options';
import { ALL_CURRENCY_CODES } from '@/shared/currencies';
import { currencySymbol } from '@/lib/data';
import { HUB_CURRENCY } from '@/shared/fx';
import { currencyName } from '@/lib/rate-history';
import { newId } from '@/lib/store/_shared/ids';
import { useFinanceStore } from '@/lib/store';
import type { MerchantPick } from '@/lib/transaction-edit';
import { cn } from '@/lib/utils';

// The searchable pickers of the forms, each with the row that opens it. They only
// say what was picked. Nothing is written until the form is saved.

/** Accounts the way the Accounts page groups them. `all` lists every ledger's, this
 *  one's first, under the ledger's name. An archived account is there only when it is
 *  the one in use, or with `archived`. */
export function useAccountOptions(
  ledgerId: string,
  { current, all = false, archived = false }: { current?: string; all?: boolean; archived?: boolean } = {},
): PickerOption[] {
  const t = useTranslations('picker');
  const accounts = useFinanceStore((s) => s.accounts);
  const groups = useFinanceStore((s) => s.accountGroups);
  const ledgers = useFinanceStore((s) => s.ledgers);
  return useMemo(() => {
    const usable = accounts.filter((a) => archived || a.isActive !== false || a.id === current);
    const option = (a: (typeof accounts)[number], group: string): PickerOption => ({
      id: a.id,
      label: a.name,
      detail: a.currency,
      showDetail: true,
      leading: <AccountTypeGlyph type={a.type} />,
      badge: a.isActive === false && <Badge variant="outline">{t('archived')}</Badge>,
      group,
    });
    const inLedger = (id: string, group?: string) => {
      const own = usable.filter((a) => a.ledgerId === id);
      if (group !== undefined) return own.map((a) => option(a, group));
      const named = groups.filter((g) => g.ledgerId === id);
      return [
        ...own.filter((a) => !named.some((g) => g.id === a.groupId)).map((a) => option(a, t('noGroup'))),
        ...named.flatMap((g) => own.filter((a) => a.groupId === g.id).map((a) => option(a, g.name))),
      ];
    };
    if (!all) return inLedger(ledgerId);
    return [...ledgers].sort((a, b) => Number(b.id === ledgerId) - Number(a.id === ledgerId)).flatMap((l) => inLedger(l.id, l.name));
  }, [accounts, groups, ledgers, ledgerId, current, all, archived, t]);
}

export function AccountRow({ label, icon = Wallet, ledgerId, value, onChange, allLedgers, note, disabled }: {
  label?: string;
  icon?: LucideIcon;
  ledgerId: string;
  value: string;
  onChange: (id: string) => void;
  /** Offer every ledger's accounts (a transfer can cross ledgers). */
  allLedgers?: boolean;
  note?: ReactNode;
  disabled?: boolean;
}) {
  const t = useTranslations('picker');
  const [open, setOpen] = useState(false);
  const accounts = useFinanceStore((s) => s.accounts);
  const ledgers = useFinanceStore((s) => s.ledgers);
  const options = useAccountOptions(ledgerId, { current: value, all: allLedgers });
  const picked = accounts.find((a) => a.id === value);
  const elsewhere = picked && picked.ledgerId !== ledgerId ? ledgers.find((l) => l.id === picked.ledgerId)?.name : undefined;
  return (
    <>
      <FormPickRow
        icon={icon}
        tone="account"
        label={label ?? t('account.label')}
        value={picked && (elsewhere ? `${picked.name} · ${elsewhere}` : picked.name)}
        placeholder={t('account.placeholder')}
        note={note ?? (picked?.isActive === false ? <RowNote>{t('archived')}</RowNote> : undefined)}
        disabled={disabled}
        onClick={() => setOpen(true)}
      />
      <SearchPicker
        open={open}
        onOpenChange={setOpen}
        title={label ?? t('account.label')}
        searchLabel={t('account.search')}
        options={options}
        selected={value}
        onPick={onChange}
      />
    </>
  );
}

/** What the picker calls "no category"; no category has this id. */
const NONE = '';

/** A ledger's categories as a tree, the income ones first or last. */
export function useCategoryOptions(ledgerId: string, income: boolean): PickerOption[] {
  const t = useTranslations('picker');
  const categories = useFinanceStore((s) => s.categories);
  return useMemo(() => {
    const list = categoryOptions(categories, ledgerId, income);
    const both = list.some((c) => c.income) && list.some((c) => !c.income);
    // A subcategory's own type can be another than its parent's; it stays under it.
    const headings = list.map((_, i) => t(list.slice(0, i + 1).findLast((c) => c.depth === 0)?.income ? 'category.income' : 'category.expense'));
    return list.map((c, i) => ({
      id: c.id,
      label: c.name,
      detail: c.depth > 0 ? c.path : undefined,
      depth: c.depth,
      leading: <CategoryGlyph icon={c.icon} color={c.color} />,
      group: both ? headings[i] : undefined,
    }));
  }, [categories, ledgerId, income, t]);
}

export function CategoryPicker({ open, onOpenChange, ledgerId, income, value, onChange, allowNone }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ledgerId: string;
  /** List income categories first. */
  income: boolean;
  value: string | null;
  onChange: (id: string | null) => void;
  allowNone?: boolean;
}) {
  const t = useTranslations('picker');
  const tCommon = useTranslations('common');
  const list = useCategoryOptions(ledgerId, income);
  const options = allowNone ? [{ id: NONE, label: tCommon('uncategorized'), leading: <CategoryGlyph /> }, ...list] : list;
  return (
    <SearchPicker
      open={open}
      onOpenChange={onOpenChange}
      title={t('category.label')}
      searchLabel={t('category.search')}
      options={options}
      selected={value ?? NONE}
      onPick={(id) => onChange(id === NONE ? null : id)}
    />
  );
}

/** A category's name with its parents, as a row says it. */
export function useCategoryPath(): (id: string | null | undefined) => string | null {
  const categories = useFinanceStore((s) => s.categories);
  return useMemo(() => {
    const byId = new Map(categories.map((c) => [c.id, c]));
    return (id) => {
      const names: string[] = [];
      for (let c = id == null ? undefined : byId.get(id); c && names.length < 10; c = c.parentId ? byId.get(c.parentId) : undefined) names.unshift(c.name);
      return names.length ? names.join(' › ') : null;
    };
  }, [categories]);
}

export function CategoryRow({ ledgerId, income, value, onChange, note, allowNone }: {
  ledgerId: string;
  income: boolean;
  value: string | null;
  onChange: (id: string | null) => void;
  note?: ReactNode;
  allowNone?: boolean;
}) {
  const t = useTranslations('picker');
  const tCommon = useTranslations('common');
  const pathOf = useCategoryPath();
  const category = useLookups().catById(value);
  const [open, setOpen] = useState(false);
  return (
    <>
      <FormPickRow
        icon={value !== null && category.icon ? <CategoryGlyph icon={category.icon} color={category.color} size={19} /> : Grid}
        tone="category"
        label={t('category.label')}
        value={pathOf(value)}
        placeholder={tCommon('uncategorized')}
        note={note}
        onClick={() => setOpen(true)}
      />
      <CategoryPicker {...{ open, onOpenChange: setOpen, ledgerId, income, value, onChange, allowNone }} />
    </>
  );
}

/** Every merchant, the verified ones first. They are shared by all ledgers. */
export function useMerchantOptions(): PickerOption[] {
  const t = useTranslations('merchantPicker');
  const merchants = useFinanceStore((s) => s.counterparties);
  return useMemo(
    () => [...merchants]
      .sort((a, b) => Number(b.verified) - Number(a.verified) || a.name.localeCompare(b.name))
      .map((m) => ({
        id: m.id,
        label: m.name,
        leading: <MerchantGlyph merchant={m} className="size-6 rounded-md text-[10px]" />,
        badge: !m.verified && <Badge variant="outline-warning">{t('unverifiedChip')}</Badge>,
      })),
    [merchants, t],
  );
}

export function MerchantPicker({ open, onOpenChange, initialQuery, onPick }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialQuery?: string;
  /** The merchant that was picked, or a name to add. */
  onPick: (pick: { id: string; name: string; verified: boolean } | { name: string }) => void;
}) {
  const t = useTranslations('merchantPicker');
  const merchants = useFinanceStore((s) => s.counterparties);
  const options = useMerchantOptions();
  return (
    <SearchPicker
      open={open}
      onOpenChange={onOpenChange}
      title={t('title')}
      searchLabel={t('searchPlaceholder')}
      options={options}
      selected={merchants.find((m) => m.name === initialQuery)?.id ?? null}
      onPick={(id) => onPick(merchants.find((m) => m.id === id)!)}
      create={{ label: (name) => t('createNew', { name }), onCreate: (name) => onPick({ name }) }}
      initialQuery={merchants.some((m) => m.name === initialQuery) ? '' : initialQuery}
      emptyText={t('emptyHint')}
    />
  );
}

export function MerchantRow({ value, onChange, note }: {
  value: string;
  onChange: (pick: MerchantPick) => void;
  note?: ReactNode;
}) {
  const t = useTranslations('picker');
  const [open, setOpen] = useState(false);
  return (
    <>
      <FormPickRow
        icon={Store}
        tone="merchant"
        label={t('merchant.label')}
        value={value}
        placeholder={t('merchant.placeholder')}
        note={note}
        onClick={() => setOpen(true)}
      />
      <MerchantPicker
        open={open}
        onOpenChange={setOpen}
        initialQuery={value}
        onPick={(m) => onChange('id' in m ? { name: m.name, verifyId: m.verified ? undefined : m.id } : { name: m.name, create: true })}
      />
    </>
  );
}

/** The tags as chips, and a picker that ticks them on and off or adds a new one. */
export function TagRow({ ledgerId, value, added, onToggle, onCreate }: {
  ledgerId: string;
  value: readonly string[];
  /** Tags typed in this form that don't exist yet. */
  added: readonly { id: string; name: string }[];
  onToggle: (id: string) => void;
  onCreate: (tag: { id: string; name: string }) => void;
}) {
  const t = useTranslations('picker');
  const [open, setOpen] = useState(false);
  const tags = useFinanceStore((s) => s.tags);
  const all = useMemo(
    () => [...added.map((a) => ({ ...a, color: null })), ...tags.filter((tag) => tag.ledgerId === ledgerId)],
    [tags, added, ledgerId],
  );
  const dot = (color: string | null) => (
    <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color ?? 'var(--muted-foreground)' }} />
  );
  return (
    <>
      <FormPickRow
        icon={Tag}
        tone="tags"
        label={t('tags.label')}
        value={value.length > 0 && (
          <span className="flex flex-wrap gap-1.5 py-0.5">
            {value.map((id) => {
              const tag = all.find((x) => x.id === id);
              return (
                <Badge key={id} size="lg" className="max-w-full min-w-0 gap-1.5">
                  {dot(tag?.color ?? null)}
                  <span className="truncate">{tag?.name ?? id}</span>
                </Badge>
              );
            })}
          </span>
        )}
        placeholder={t('tags.placeholder')}
        onClick={() => setOpen(true)}
      />
      <SearchPicker
        open={open}
        onOpenChange={setOpen}
        title={t('tags.label')}
        searchLabel={t('tags.search')}
        options={all.map((tag) => ({ id: tag.id, label: tag.name, leading: <span className="flex w-6 justify-center">{dot(tag.color)}</span> }))}
        selected={value}
        onPick={onToggle}
        create={{ label: (name) => t('tags.create', { name }), onCreate: (name) => onCreate({ id: newId('tag'), name }) }}
        emptyText={t('tags.empty')}
      />
    </>
  );
}

/** A row that picks any number from a list: a budget's categories, accounts, tags
 *  and merchants. Empty means all, which the row says. */
export function MultiPickRow({ icon, tone = 'plain', label, options, selected, onChange, emptyLabel }: {
  icon?: LucideIcon;
  tone?: FormTone;
  label: string;
  options: readonly PickerOption[];
  selected: ReadonlySet<string>;
  onChange: (ids: string[]) => void;
  /** What no pick means. */
  emptyLabel: string;
}) {
  const t = useTranslations('picker');
  const [open, setOpen] = useState(false);
  const names = options.filter((o) => selected.has(o.id)).map((o) => o.label);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange([...next]);
  };
  return (
    <>
      <FormPickRow
        icon={icon ?? Filter}
        tone={tone}
        label={label}
        value={names.length > 0 && (
          <span className="flex flex-wrap gap-1.5 py-0.5">
            {names.map((name) => <Badge key={name} size="lg" className="max-w-full min-w-0"><span className="truncate">{name}</span></Badge>)}
          </span>
        )}
        placeholder={emptyLabel}
        onClick={() => setOpen(true)}
      />
      <SearchPicker
        open={open}
        onOpenChange={setOpen}
        title={label}
        searchLabel={t('searchFor', { what: label })}
        options={options}
        selected={[...selected]}
        onPick={toggle}
      />
    </>
  );
}

/** Every currency there is, the ledger file's own first. Found by code, by symbol or
 *  by its name in the reader's language. */
function CurrencySearch({ open, onOpenChange, title, value, onChange, hub }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  value: string;
  onChange: (code: string) => void;
  hub: boolean;
}) {
  const t = useTranslations('picker.currency');
  const locale = useLocale();
  const { first } = useTrackedCurrencies();
  const options = useMemo<PickerOption[]>(() => {
    if (!open) return [];
    const yours = new Set([...first, value].filter(Boolean));
    const codes = [...new Set([...ALL_CURRENCY_CODES, ...yours])].sort().filter((code) => hub || code !== HUB_CURRENCY);
    const option = (code: string, group: string): PickerOption => {
      const symbol = currencySymbol(code);
      return { id: code, label: symbol ? `${code} (${symbol})` : code, detail: currencyName(code, locale), showDetail: true, group };
    };
    return [
      ...codes.filter((code) => yours.has(code)).map((code) => option(code, t('yours'))),
      ...codes.filter((code) => !yours.has(code)).map((code) => option(code, t('others'))),
    ];
  }, [open, first, value, hub, locale, t]);
  return (
    <SearchPicker open={open} onOpenChange={onOpenChange} title={title} searchLabel={t('search')} options={options} selected={value} onPick={onChange} />
  );
}

interface CurrencyPickerProps {
  id?: string;
  /** What the currency is for: the row's label, or the box's name. */
  label: string;
  /** '' while none is picked. */
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
}

/** Pick a currency, as a row of a form, or with `inline` as the code at the end of an
 *  amount's row. `hub` false leaves out the US dollar, which has no rate of its own. */
export function CurrencyPicker({ id, label, value, onChange, disabled, hub = true, inline = false }: CurrencyPickerProps & {
  hub?: boolean;
  inline?: boolean;
}) {
  const t = useTranslations('picker.currency');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      {inline ? (
        <button
          type="button"
          id={id}
          aria-haspopup="dialog"
          aria-label={`${label}: ${value}`}
          disabled={disabled}
          onClick={() => setOpen(true)}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/60 -mr-2 flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[15px] outline-none focus-visible:ring-2 disabled:cursor-default disabled:opacity-60"
        >
          {value}
          <ChevD size={14} aria-hidden />
        </button>
      ) : (
        <FormPickRow
          icon={Coins}
          tone="amount"
          label={label}
          id={id}
          value={value && `${value} · ${currencyName(value, locale)}`}
          placeholder={t('placeholder')}
          disabled={disabled}
          onClick={() => setOpen(true)}
        />
      )}
      <CurrencySearch {...{ open, onOpenChange: setOpen, title: label, value, onChange, hub }} />
    </>
  );
}

/** The same as a box, beside a setting or in a small dialog: it looks like an
 *  OptionSelect, and opens the search. */
export function CurrencySelect({ id, label, value, onChange, disabled, size, className }: CurrencyPickerProps & {
  size?: 'sm' | 'default';
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        id={id}
        variant="outline"
        size={size}
        aria-haspopup="dialog"
        aria-label={`${label}: ${value}`}
        disabled={disabled}
        onClick={() => setOpen(true)}
        className={cn('justify-between font-normal', className)}
      >
        {value}
        <ChevD aria-hidden className="text-muted-foreground opacity-50" />
      </Button>
      <CurrencySearch {...{ open, onOpenChange: setOpen, title: label, value, onChange, hub: true }} />
    </>
  );
}

/** One from a short list: the budget's cycle, its group, a scheduled item's day. */
export function ChoiceRow({ icon, tone = 'plain', label, value, placeholder, options, onChange, disabled, note, stacked = false }: {
  icon: LucideIcon;
  tone?: FormTone;
  label: string;
  value: string;
  /** Shown when nothing is picked yet. */
  placeholder?: string;
  options: readonly PickerOption[];
  onChange: (id: string) => void;
  disabled?: boolean;
  note?: ReactNode;
  /** Inside a row of someone else's: no card divider or chevron of its own layout. */
  stacked?: boolean;
}) {
  const t = useTranslations('picker');
  const [open, setOpen] = useState(false);
  return (
    <>
      <FormPickRow
        icon={icon}
        tone={tone}
        label={label}
        className={stacked ? 'min-h-10 px-0 py-0' : undefined}
        value={options.find((o) => o.id === value)?.label}
        placeholder={placeholder ?? value}
        disabled={disabled}
        note={note}
        onClick={() => setOpen(true)}
      />
      <SearchPicker open={open} onOpenChange={setOpen} title={label} searchLabel={t('searchFor', { what: label })} options={options} selected={value} onPick={onChange} />
    </>
  );
}
