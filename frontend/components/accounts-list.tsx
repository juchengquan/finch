'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AccountTypeGlyph } from '@/components/account-type-glyph';
import { Amount } from '@/components/ui/amount';
import { GroupCard } from '@/components/ui/group-card';
import { HeaderButton } from '@/components/ui/header-button';
import { ListCard, ListLinkRow, ListRow } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { Dots, Edit, Filter, List, Plus, Tags, Wallet, X } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { ReconcileSeal } from '@/components/reconcile-status';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SearchButton } from '@/components/command-palette';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { EmptyState } from '@/components/empty-state';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useClosedGroups } from '@/components/use-closed-groups';
import { useHydrated } from '@/components/use-hydrated';
import { useFinanceStore } from '@/lib/store';
import { netWorthTotals } from '@/lib/select';
import { CURRENCIES } from '@/lib/data';
import { ACCOUNT_DEFAULT_HEX } from '@/lib/colors';
import { ACCOUNT_TYPE_OPTIONS } from '@/lib/account-types';
import type { AccountRow } from '@/lib/db/domain/accounts/types';

/** The rows of one group: its accounts, then its archived ones when those are
 *  shown, faded and with a way back. No wrapper: the card draws its dividers between
 *  its direct children. */
function AccountRows({
  accounts,
  archived,
  selectedId,
  onUnarchive,
}: {
  accounts: AccountRow[];
  archived: AccountRow[];
  selectedId: string | null;
  onUnarchive: (account: AccountRow) => void;
}) {
  const t = useTranslations('accounts');
  const { toBase } = useMoney();
  return (
    <>
      {accounts.map((a) => (
        <ListLinkRow
          key={a.id}
          href={`/accounts/${a.id}`}
          current={a.id === selectedId}
          leading={<AccountTypeGlyph type={a.type} />}
          title={a.name}
          badge={<ReconcileSeal account={a} />}
          figure={<Amount value={toBase(a.balance, a.currency)} className="font-medium" />}
        />
      ))}
      {archived.map((a) => (
        <ListRow
          key={a.id}
          leading={<AccountTypeGlyph type={a.type} className="opacity-55" />}
          title={<span className="text-muted-foreground">{a.name}</span>}
          subtitle={t('archived.subtitle', { date: (a.archivedAt ?? '').slice(0, 10) })}
          trailing={
            <Button variant="outline" size="sm" onClick={() => onUnarchive(a)}>
              {t('unarchive.button')}
            </Button>
          }
        />
      ))}
    </>
  );
}

/** The create form's choice for an account without a group. */
const NO_GROUP = 'none';

const EMPTY_DRAFT = { name: '', type: 'savings', group: NO_GROUP, currency: '', openingBalance: '', color: ACCOUNT_DEFAULT_HEX };

const CURRENCY_CODES = Object.keys(CURRENCIES);

interface GroupDraft {
  id: string | null; // null => create
  name: string;
}
const EMPTY_GROUP_DRAFT: GroupDraft = { id: null, name: '' };

/** The list on /accounts, and beside an open account: net worth, All Transactions,
 *  accounts without a group, then the groups. The same order as on iOS. */
export function AccountsList({ selectedId }: { selectedId: string | null }) {
  const { toBase } = useMoney();
  const { active, activeId } = useLedger();
  const t = useTranslations('accounts');
  const tCommon = useTranslations('common');
  const accounts = useFinanceStore((s) => s.accounts);
  const accountGroups = useFinanceStore((s) => s.accountGroups);
  const createAccount = useFinanceStore((s) => s.createAccount);
  const createAccountGroup = useFinanceStore((s) => s.createAccountGroup);
  const updateAccountGroup = useFinanceStore((s) => s.updateAccountGroup);
  const deleteAccountGroup = useFinanceStore((s) => s.deleteAccountGroup);
  const unarchiveAccount = useFinanceStore((s) => s.unarchiveAccount);

  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupDraft, setGroupDraft] = useState<GroupDraft>(EMPTY_GROUP_DRAFT);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const { isOpen, setOpen } = useClosedGroups('accounts', activeId);
  const hydrated = useHydrated();

  const ledgerGroups = accountGroups.filter((g) => g.ledgerId === activeId);
  const groupOptions = [...ledgerGroups, { id: NO_GROUP, name: t('createDialog.noGroup') }];

  const openCreate = () => {
    setDraft({ ...EMPTY_DRAFT, group: ledgerGroups[0]?.id ?? NO_GROUP, currency: active.base });
    setCreateOpen(true);
  };

  const saveCreate = () => {
    const name = draft.name.trim();
    if (!name) return;
    createAccount({
      name,
      type: draft.type,
      currency: draft.currency || active.base,
      groupId: draft.group === NO_GROUP ? null : draft.group,
      openingBalance: Number(draft.openingBalance) || 0,
      color: draft.color,
      ledgerId: activeId,
    });
    toast.success(t('createDialog.createdToast'), { description: name });
    setCreateOpen(false);
  };

  const ledgerAccounts = accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  const archivedAccounts = showArchived ? accounts.filter((a) => a.ledgerId === activeId && a.isActive === false) : [];
  // An account whose group is gone is listed with the ones that never had any.
  const inGroup = (rows: AccountRow[], groupId: string | null) =>
    rows.filter((a) => (ledgerGroups.some((g) => g.id === a.groupId) ? a.groupId : null) === groupId);
  const subtotal = (rows: AccountRow[]) => rows.reduce((s, a) => s + toBase(a.balance, a.currency), 0);
  const totals = netWorthTotals(accounts, activeId, toBase, active.base);

  const openCreateGroup = () => {
    setGroupDraft(EMPTY_GROUP_DRAFT);
    setGroupDialogOpen(true);
  };

  const openEditGroup = (id: string) => {
    const g = ledgerGroups.find((x) => x.id === id);
    if (!g) return;
    setGroupDraft({ id: g.id, name: g.name });
    setGroupDialogOpen(true);
  };

  const saveGroup = () => {
    const name = groupDraft.name.trim();
    if (!name) return;
    if (groupDraft.id) {
      updateAccountGroup(groupDraft.id, { name });
      toast.success(t('groupDialog.updatedToast'));
    } else {
      createAccountGroup({ name, ledgerId: activeId });
      toast.success(t('groupDialog.createdToast'), { description: name });
    }
    setGroupDialogOpen(false);
  };

  const confirmDelete = () => {
    if (!confirmDeleteGroupId) return;
    deleteAccountGroup(confirmDeleteGroupId);
    toast.success(t('deleteGroupDialog.deletedToast'));
    setConfirmDeleteGroupId(null);
  };

  const addMenuItems = (
    <>
      <DropdownMenuItem onClick={() => openCreate()}>
        <Wallet size={14} />
        {t('menu.newAccount')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => openCreateGroup()}>
        <Tags size={14} />
        {t('menu.newGroup')}
      </DropdownMenuItem>
    </>
  );

  const filterMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderButton aria-label={t('filter.aria')}><Filter size={18} /></HeaderButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuCheckboxItem checked={showArchived} onCheckedChange={(v) => setShowArchived(!!v)}>
          {t('filter.includeArchived')}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const header = (
    <ScreenHeader
      title={t('title')}
      trailing={
        <>
          {filterMenu}
          <SearchButton />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <HeaderButton aria-label={t('addAria')}><Plus size={18} /></HeaderButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    />
  );

  // Wait for the first server load before painting: until then the store is empty
  // or the seed, never what the ledger actually holds.
  if (!hydrated) return <MobilePage header={header}><PageSkeleton rows={5} /></MobilePage>;

  const deleteTarget = confirmDeleteGroupId ? ledgerGroups.find((g) => g.id === confirmDeleteGroupId) : null;
  const deleteTargetAcctCount = deleteTarget ? inGroup(ledgerAccounts, deleteTarget.id).length : 0;

  const handleUnarchive = (a: AccountRow) => {
    unarchiveAccount(a.id);
    toast.success(t('unarchive.toast', { name: a.name }));
  };
  const rowsOf = (groupId: string | null) => {
    const rows = { accounts: inGroup(ledgerAccounts, groupId), archived: inGroup(archivedAccounts, groupId) };
    return { ...rows, empty: rows.accounts.length + rows.archived.length === 0 };
  };
  const ungrouped = rowsOf(null);

  return (
    <MobilePage header={header}>
      <PageBody className="columns:pr-4 flex flex-col gap-3">
        <SectionHeader
          className="-mb-1 max-md:hidden"
          title={t('allAccounts')}
          action={
            <>
              {filterMenu}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline">
                    <Plus size={14} />
                    {t('newButton')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
              </DropdownMenu>
            </>
          }
        />

        <ListCard>
          <dl className="flex justify-between gap-4 px-4 py-3">
            {([['netWorth', totals.netWorth], ['liabilities', totals.liabilities]] as const).map(([key, value]) => (
              <div key={key} className="last:text-right">
                <dt className="text-muted-foreground text-[13px]">{t(key)}</dt>
                <dd><Amount value={value} className="text-[17px] font-semibold whitespace-nowrap" /></dd>
              </div>
            ))}
          </dl>
          <ListLinkRow href="/activity" icon={List} title={t('allTransactions')} />
        </ListCard>

        {ledgerAccounts.length === 0 && (
          <EmptyState
            title={t.rich('empty.title', {
              ledger: () => <span className="text-foreground font-medium">{active.name}</span>,
            })}
            description={t('empty.description')}
          />
        )}

        {!ungrouped.empty && (
          <ListCard>
            <AccountRows {...ungrouped} selectedId={selectedId} onUnarchive={handleUnarchive} />
          </ListCard>
        )}

        {ledgerGroups.map((g) => {
          const rows = rowsOf(g.id);
          return (
            <GroupCard
              key={g.id}
              open={isOpen(g.id)}
              onOpenChange={(open) => setOpen(g.id, open)}
              title={g.name}
              figure={rows.accounts.length > 0 ? <Amount value={subtotal(rows.accounts)} kind="inherit" /> : undefined}
              action={
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('groupActionsAria', { name: g.name })}
                      className="text-muted-foreground rounded-full"
                    >
                      <Dots size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => openEditGroup(g.id)}>
                      <Edit size={14} />
                      {t('groupActions.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => setConfirmDeleteGroupId(g.id)}>
                      <X size={14} />
                      {t('groupActions.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            >
              {rows.empty
                ? <EmptyState variant="inline" title={t('emptyGroup')} />
                : <AccountRows {...rows} selectedId={selectedId} onUnarchive={handleUnarchive} />}
            </GroupCard>
          );
        })}
      </PageBody>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('createDialog.title')}</DialogTitle>
            <DialogDescription>{t('createDialog.description', { ledger: active.name })}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="new-name">{t('createDialog.name')}</Label>
              <Input id="new-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="new-type">{t('createDialog.type')}</Label>
                <Select value={draft.type} onValueChange={(v) => setDraft({ ...draft, type: v })} items={ACCOUNT_TYPE_OPTIONS}>
                  <SelectTrigger id="new-type" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ACCOUNT_TYPE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="new-group">{t('createDialog.group')}</Label>
                <Select
                  value={draft.group}
                  onValueChange={(v) => setDraft({ ...draft, group: v })}
                  items={Object.fromEntries(groupOptions.map((g) => [g.id, g.name]))}
                >
                  <SelectTrigger id="new-group" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {groupOptions.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="new-currency">{t('createDialog.currency')}</Label>
                <Select value={draft.currency} onValueChange={(v) => setDraft({ ...draft, currency: v })}>
                  <SelectTrigger id="new-currency" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CURRENCY_CODES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="new-balance">{t('createDialog.openingBalance', { currency: draft.currency || active.base })}</Label>
                <Input id="new-balance" inputMode="decimal" value={draft.openingBalance} onChange={(e) => setDraft({ ...draft, openingBalance: e.target.value })} placeholder={t('createDialog.openingBalancePlaceholder')} />
              </Field>
            </div>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="new-color">{t('createDialog.cardColor')}</Label>
              <input id="new-color" type="color" value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.target.value })} className="border-border h-9 w-full cursor-pointer rounded-md border bg-transparent" />
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={saveCreate} disabled={!draft.name.trim()}>{tCommon('create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{groupDraft.id ? t('groupDialog.editTitle') : t('groupDialog.newTitle')}</DialogTitle>
            <DialogDescription>
              {groupDraft.id ? t('groupDialog.editDescription') : t('groupDialog.newDescription', { ledger: active.name })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="group-name">{t('groupDialog.name')}</Label>
              <Input
                id="group-name"
                value={groupDraft.name}
                onChange={(e) => setGroupDraft({ ...groupDraft, name: e.target.value })}
                autoFocus
              />
            </Field>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={saveGroup} disabled={!groupDraft.name.trim()}>
              {groupDraft.id ? tCommon('save') : tCommon('create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmDeleteGroupId} onOpenChange={(o) => !o && setConfirmDeleteGroupId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteGroupDialog.title')}</DialogTitle>
            <DialogDescription>
              {deleteTarget?.name}
              {deleteTargetAcctCount > 0 && (
                <> · {t('deleteGroupDialog.moveHint', { count: deleteTargetAcctCount })}</>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirmDelete}>{tCommon('delete')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
