'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Amount } from '@/components/ui/amount';
import { GroupCard } from '@/components/ui/group-card';
import { HeaderButton } from '@/components/ui/header-button';
import { ListCard, ListLinkRow, ListRow } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { Dots, Edit, Filter, List, Plus, Tags, Wallet, X } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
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
import { TransactionRow } from '@/components/transaction-row';
import { EmptyState } from '@/components/empty-state';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { selectTransactions } from '@/lib/select';
import { useFinanceStore } from '@/lib/store';
import { MOCK, CURRENCIES } from '@/lib/data';
import { ACCOUNT_DEFAULT_HEX, ACCOUNT_SWATCH_FALLBACK_HEX } from '@/lib/colors';
import { ACCOUNT_TYPE_OPTIONS } from '@/lib/account-types';
import { apiFetch } from '@/lib/api-client';
import type { AccountRow } from '@/lib/db/domain/accounts/queries';

type GroupWithAccounts = {
  id: string;
  name: string;
  accounts: { id: string; name: string; color: string }[];
};

// Reserved id for the "ungrouped" bucket — accounts with no group_id.
// Never collides with real group ids (which use the `ag-` prefix or the seed ids).
const UNGROUPED_ID = '__ungrouped__';

// One foldable card per account group. Accounts are created via the header's +
// menu; an empty group says so. When `showArchived` is true, a group's archived
// accounts follow its active ones, faded, with an Unarchive button.
function AccountGroups({
  groups,
  balanceOf,
  onEditGroup,
  onDeleteGroup,
  archivedAccounts,
  showArchived,
  onUnarchive,
}: {
  groups: GroupWithAccounts[];
  balanceOf: (id: string) => number;
  onEditGroup: (groupId: string) => void;
  onDeleteGroup: (groupId: string) => void;
  archivedAccounts: AccountRow[];
  showArchived: boolean;
  onUnarchive: (id: string, name: string) => void;
}) {
  const t = useTranslations('accounts');
  return (
    <div className="flex flex-col gap-3">
      {groups.map((g) => {
        const groupTotal = g.accounts.reduce((s, a) => s + balanceOf(a.id), 0);
        // Bucket archived rows by group — accounts with no group land in the
        // synthetic UNGROUPED bucket (groupId = ''), matching the active rows.
        const archivedInGroup = showArchived
          ? archivedAccounts.filter((a) => (a.groupId ?? '') === (g.id === UNGROUPED_ID ? '' : g.id))
          : [];
        return (
          <GroupCard
            key={g.id}
            title={g.name}
            figure={g.accounts.length > 0 ? <Amount value={groupTotal} kind="inherit" /> : undefined}
            action={
              g.id === UNGROUPED_ID ? undefined : (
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
                    <DropdownMenuItem onClick={() => onEditGroup(g.id)}>
                      <Edit size={14} />
                      {t('groupActions.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => onDeleteGroup(g.id)}>
                      <X size={14} />
                      {t('groupActions.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }
          >
            {g.accounts.length === 0 && archivedInGroup.length === 0 && (
              <EmptyState variant="inline" title={t('emptyGroup')} />
            )}
            {g.accounts.map((a) => (
              <ListLinkRow
                key={a.id}
                href={`/accounts/${a.id}`}
                leading={
                  <span aria-hidden className="flex w-6 shrink-0 justify-center">
                    <span className="size-3 rounded-full" style={{ background: a.color }} />
                  </span>
                }
                title={a.name}
                figure={<Amount value={balanceOf(a.id)} className="font-medium" />}
              />
            ))}
            {archivedInGroup.map((a) => (
              <ListRow
                key={`archived-${a.id}`}
                title={<span className="text-muted-foreground">{a.name}</span>}
                subtitle={t('archived.subtitle', { date: (a.archivedAt ?? '').slice(0, 10) })}
                trailing={
                  <Button variant="outline" size="sm" onClick={() => onUnarchive(a.id, a.name)}>
                    {t('unarchive.button')}
                  </Button>
                }
              />
            ))}
          </GroupCard>
        );
      })}
    </div>
  );
}

const EMPTY_DRAFT = { name: '', type: 'savings', group: 'cash', currency: '', openingBalance: '', color: ACCOUNT_DEFAULT_HEX };

const CURRENCY_CODES = Object.keys(CURRENCIES);

interface GroupDraft {
  id: string | null; // null => create
  name: string;
}
const EMPTY_GROUP_DRAFT: GroupDraft = { id: null, name: '' };

export default function AccountsPage() {
  const { toBase } = useMoney();
  const { active, activeId } = useLedger();
  const t = useTranslations('accounts');
  const tCommon = useTranslations('common');
  const allTxns = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const accountGroups = useFinanceStore((s) => s.accountGroups);
  const createAccount = useFinanceStore((s) => s.createAccount);
  const createAccountGroup = useFinanceStore((s) => s.createAccountGroup);
  const updateAccountGroup = useFinanceStore((s) => s.updateAccountGroup);
  const deleteAccountGroup = useFinanceStore((s) => s.deleteAccountGroup);
  // Recent activity shows confirmed transactions only; unconfirmed (pending)
  // items live in the per-account "To confirm" section and the Pending screen.
  const recentTxns = selectTransactions(allTxns, { ledgerId: activeId, status: 'confirmed', limit: 8 });

  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupDraft, setGroupDraft] = useState<GroupDraft>(EMPTY_GROUP_DRAFT);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archivedAccounts, setArchivedAccounts] = useState<AccountRow[]>([]);
  const hydrated = useHydrated();

  useEffect(() => {
    if (!showArchived) return;
    // Re-fetch whenever the filter is on AND either the toggle has just been
    // turned on (showArchived flipped) or the active ledger changed. We don't
    // try to be clever about caching — listArchivedAccounts is cheap and the
    // staleness surface (a fresh archive not showing in the ghost list) is
    // more annoying than a re-fetch on toggle. Switching ledgers with the
    // filter on also re-fetches, so the ghost list stays scoped to the active
    // ledger.
    let cancelled = false;
    (async () => {
      const res = await apiFetch(`accounts/archived?ledgerId=${encodeURIComponent(activeId)}`);
      if (!res.ok) throw new Error(`listArchivedAccounts HTTP ${res.status}`);
      const rows = (await res.json()) as AccountRow[];
      if (!cancelled) {
        setArchivedAccounts(rows);
      }
    })().catch((err) => console.error('listArchivedAccounts failed', err));
    return () => {
      cancelled = true;
    };
  }, [showArchived, activeId]);

  const openCreate = (groupId?: string) => {
    setDraft({ ...EMPTY_DRAFT, group: groupId ?? 'cash', currency: active.base });
    setCreateOpen(true);
  };

  const saveCreate = () => {
    const name = draft.name.trim();
    if (!name) return;
    createAccount({
      name,
      type: draft.type,
      currency: draft.currency || active.base,
      groupId: draft.group,
      openingBalance: Number(draft.openingBalance) || 0,
      color: draft.color,
      ledgerId: activeId,
    });
    toast.success(t('createDialog.createdToast'), { description: name });
    setCreateOpen(false);
  };

  // Accounts (name/color/group) and balances now come from the projected
  // DB rows; the static mock is only a pre-hydration fallback so first paint
  // isn't empty.
  const ledgerAccountRows = accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  // Balances are stored in each account's own currency; re-express them in the
  // ledger base so group subtotals and net worth (which sum across accounts) and
  // the base→display `fmt` are all valid. A no-op when account currency == base.
  const balanceOf = (id: string) => {
    const a = ledgerAccountRows.find((r) => r.id === id);
    return a ? toBase(a.balance, a.currency) : 0;
  };

  const ledgerAccounts = hydrated
    ? ledgerAccountRows.map((a) => ({ id: a.id, name: a.name, color: a.color ?? ACCOUNT_SWATCH_FALLBACK_HEX, group: a.groupId ?? '' }))
    : MOCK.accounts
        .filter((a) => ((a as { ledger?: string }).ledger ?? 'personal') === activeId)
        .map((a) => ({ id: a.id, name: a.name, color: a.color, group: a.group }));

  const ledgerGroups = accountGroups.filter((g) => g.ledgerId === activeId);
  // Pre-hydration fallback so first paint still has the seed groups.
  const groupShells: { id: string; name: string }[] = hydrated
    ? ledgerGroups.map((g) => ({ id: g.id, name: g.name }))
    : MOCK.accountGroups.map((g) => ({ id: g.id, name: g.name }));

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

  // Optimistic local-state remove — the ghost row vanishes immediately. The
  // store action fires syncMutation('unarchiveAccount', …); the server's
  // projected state comes back and the row reappears in the active list.
  const handleUnarchive = (id: string, name: string) => {
    setArchivedAccounts((prev) => prev.filter((a) => a.id !== id));
    useFinanceStore.getState().unarchiveAccount(id);
    toast.success(t('unarchive.toast'), { description: name });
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
    <DropdownMenuContent align="end">
      <DropdownMenuCheckboxItem checked={showArchived} onCheckedChange={(v) => setShowArchived(!!v)}>
        {t('filter.includeArchived')}
      </DropdownMenuCheckboxItem>
    </DropdownMenuContent>
  );

  const trailing = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <HeaderButton aria-label={t('filter.aria')}><Filter size={18} /></HeaderButton>
        </DropdownMenuTrigger>
        {filterMenu}
      </DropdownMenu>
      <SearchButton />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <HeaderButton aria-label={t('addAria')}><Plus size={18} /></HeaderButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const createDialog = (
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
                items={Object.fromEntries(groupShells.map((g) => [g.id, g.name]))}
              >
                <SelectTrigger id="new-group" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {groupShells.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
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
  );

  // Wait for the first server load before painting: the mock/seed accounts
  // below are only a fallback, never what the ledger actually holds.
  if (!hydrated) {
    return (
      <MobilePage>
        <ScreenHeader title={t('title')} trailing={trailing} />
        <PageSkeleton rows={5} />
      </MobilePage>
    );
  }

  if (ledgerAccounts.length === 0) {
    return (
      <MobilePage>
        <ScreenHeader title={t('title')} trailing={trailing} />
        <EmptyState
          variant="page"
          icon="wallet"
          title={t.rich('empty.title', {
            ledger: () => <span className="text-foreground font-medium">{active.name}</span>,
          })}
          description={t('empty.description')}
        />
        {createDialog}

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
                <Label htmlFor="group-name-empty">{t('groupDialog.name')}</Label>
                <Input
                  id="group-name-empty"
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
      </MobilePage>
    );
  }

  const ungroupedAccts = ledgerAccounts.filter((a) => !a.group || !groupShells.some((g) => g.id === a.group));
  const groupedAccounts = [
    ...groupShells.map((g) => ({ id: g.id, name: g.name, accounts: ledgerAccounts.filter((a) => a.group === g.id) })),
    ...(ungroupedAccts.length ? [{ id: UNGROUPED_ID, name: t('ungroupedLabel'), accounts: ungroupedAccts }] : []),
  ];

  const deleteTarget = confirmDeleteGroupId ? ledgerGroups.find((g) => g.id === confirmDeleteGroupId) : null;
  const deleteTargetAcctCount = deleteTarget ? ledgerAccounts.filter((a) => a.group === deleteTarget.id).length : 0;

  return (
    <MobilePage>
      <ScreenHeader title={t('title')} trailing={trailing} />

      <PageBody className="lg:grid lg:grid-cols-[1.7fr_1fr] lg:items-start lg:gap-8">
        <div className="min-w-0">
          {/* Phones: Activity isn't a tab, this is the way to it. */}
          <ListCard className="mb-3 md:hidden">
            <ListLinkRow href="/activity" icon={List} title={t('allTransactions')} />
          </ListCard>
          <SectionHeader
            className="max-md:hidden"
            title={t('allAccounts')}
            action={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline">
                    <Plus size={14} />
                    {t('newButton')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
              </DropdownMenu>
            }
          />
          <AccountGroups
            groups={groupedAccounts}
            balanceOf={balanceOf}
            onEditGroup={openEditGroup}
            onDeleteGroup={setConfirmDeleteGroupId}
            archivedAccounts={archivedAccounts}
            showArchived={showArchived}
            onUnarchive={handleUnarchive}
          />
        </div>

        <aside className="hidden min-w-0 md:block md:max-lg:mt-6">
          <SectionHeader className="min-h-8" title={t('recentActivity')} />
          <ListCard>
            {recentTxns.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}
          </ListCard>
        </aside>
      </PageBody>
      {createDialog}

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
