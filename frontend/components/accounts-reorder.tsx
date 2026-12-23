'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AccountTypeGlyph } from '@/components/account-type-glyph';
import { EmptyState } from '@/components/empty-state';
import { ChevD, ChevU } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { GroupCard } from '@/components/ui/group-card';
import { ListCard, ListRow } from '@/components/ui/list-card';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { accountOrderChanges, accountSections, currentSections, moveAccount, moveAccountGroup, type AccountSection } from '@/lib/order';
import { useFinanceStore } from '@/lib/store';

const openAccounts = (all: readonly AccountRow[], ledgerId: string) => all.filter((a) => a.ledgerId === ledgerId && a.isActive !== false);

/** Up and down, side by side. Not `disabled` where there is no further to go: that would
 *  take the focus away from whoever moves a row there with the keyboard. */
function Arrows({ id, labels, can, onMove }: {
  id: string;
  labels: Record<-1 | 1, string>;
  can: Record<-1 | 1, boolean>;
  onMove: (dir: -1 | 1) => void;
}) {
  return (
    <span className="flex shrink-0 gap-1">
      {([[-1, ChevU], [1, ChevD]] as const).map(([dir, Icon]) => (
        <Button
          key={dir}
          variant="outline"
          size="icon"
          className="size-9 aria-disabled:opacity-50"
          data-move={`${id} ${dir}`}
          aria-label={labels[dir]}
          title={labels[dir]}
          aria-disabled={!can[dir]}
          onClick={() => { if (can[dir]) onMove(dir); }}
        >
          <Icon size={14} />
        </Button>
      ))}
    </span>
  );
}

/**
 * The accounts list while it is put in order: arrows on each account and each group. An
 * account at the edge of its group goes on into the next one.
 *
 * Nothing is written until this goes away: by Done, by leaving the page or the ledger, or
 * when the window is hidden, reloaded or closed.
 */
export function AccountsReorder({ ledgerId }: { ledgerId: string }) {
  const t = useTranslations('accounts.reorder');
  const tSortable = useTranslations('sortable');
  const allAccounts = useFinanceStore((s) => s.accounts);
  const allGroups = useFinanceStore((s) => s.accountGroups);
  const saveAccountOrder = useFinanceStore((s) => s.saveAccountOrder);
  const accounts = useMemo(() => openAccounts(allAccounts, ledgerId), [allAccounts, ledgerId]);
  const groups = useMemo(() => allGroups.filter((g) => g.ledgerId === ledgerId), [allGroups, ledgerId]);

  const [draft, setDraft] = useState<AccountSection[] | null>(null);
  const now = useMemo(() => accountSections(groups, accounts), [groups, accounts]);
  const sections = useMemo(() => (draft ? currentSections(draft, now) : now), [draft, now]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState('');

  const save = useRef(() => {});
  useEffect(() => {
    save.current = () => {
      if (!draft) return;
      // As the store has them now: this can run twice before anything is drawn again.
      const store = useFinanceStore.getState();
      const accounts = openAccounts(store.accounts, ledgerId);
      const groups = store.accountGroups.filter((g) => g.ledgerId === ledgerId);
      const changes = accountOrderChanges(currentSections(draft, accountSections(groups, accounts)), groups, accounts);
      if (changes.groups.length + changes.accounts.length > 0) void saveAccountOrder(changes);
    };
  });
  // Before the list is drawn again, or it would show the old order for a moment.
  useLayoutEffect(() => () => save.current(), []);
  // A reload or the end of the installed app takes nothing down first. Both events:
  // not every Safari sends the first when a page is left.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') save.current(); };
    const onLeave = () => save.current();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    };
  }, []);

  // A row that went to another place, or another card, has lost the focus on the way.
  const root = useRef<HTMLDivElement>(null);
  const pressed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!pressed.current) return;
    const button = root.current?.querySelector<HTMLElement>(`[data-move="${pressed.current}"]`);
    pressed.current = null;
    button?.focus();
    button?.scrollIntoView({ block: 'nearest' });
  }, [sections]);

  const groupName = (id: string | null) => groups.find((g) => g.id === id)?.name ?? t('noGroup');
  const fold = (id: string, away: boolean) => setFolded((all) => new Set(away ? [...all, id] : [...all].filter((other) => other !== id)));

  const put = (next: AccountSection[] | null, key: string, words: (next: AccountSection[]) => string) => {
    if (!next) return;
    pressed.current = key;
    setDraft(next);
    setSaid(words(next));
  };
  const move = (id: string, name: string, dir: -1 | 1) => {
    put(moveAccount(sections, id, dir), `${id} ${dir}`, (next) => {
      const { groupId, ids } = next.find((section) => section.ids.includes(id))!;
      if (groupId) fold(groupId, false);
      return `${groupName(groupId)}: ${tSortable('moved', { name, position: ids.indexOf(id) + 1, count: ids.length })}`;
    });
  };
  const moveGroup = (id: string, name: string, dir: -1 | 1) => {
    // The accounts without a group come first and aren't one.
    put(moveAccountGroup(sections, id, dir), `${id} ${dir}`, (next) =>
      tSortable('moved', { name, position: next.findIndex((section) => section.groupId === id), count: next.length - 1 }));
  };

  const rowsOf = ({ ids }: AccountSection, at: number) => ids.map((id, i) => {
    const { name, type } = accounts.find((a) => a.id === id)!;
    /** Where one more press puts it, when that is another group. */
    const label = (dir: -1 | 1) => {
      const inside = i + dir >= 0 && i + dir < ids.length;
      const next = sections[at + dir];
      if (inside || !next) return tSortable(dir < 0 ? 'up' : 'down', { name });
      return next.groupId ? t('toGroup', { name, group: groupName(next.groupId) }) : t('outOfGroup', { name });
    };
    return (
      <ListRow
        key={id}
        leading={<AccountTypeGlyph type={type} />}
        title={name}
        trailing={
          <Arrows
            id={id}
            labels={{ [-1]: label(-1), 1: label(1) }}
            can={{ [-1]: i > 0 || at > 0, 1: i < ids.length - 1 || at < sections.length - 1 }}
            onMove={(dir) => move(id, name, dir)}
          />
        }
      />
    );
  });

  return (
    <div ref={root} data-slot="accounts-reorder" className="flex flex-col gap-3">
      <p className="text-muted-foreground px-4 text-[13px]">{t('hint')}</p>
      <p role="status" className="sr-only">{said}</p>
      {sections.map((section, at) => {
        const { groupId, ids } = section;
        if (groupId === null) return ids.length > 0 && <ListCard key="none">{rowsOf(section, at)}</ListCard>;
        const name = groupName(groupId);
        return (
          <GroupCard
            key={groupId}
            title={name}
            open={!folded.has(groupId)}
            onOpenChange={(open) => fold(groupId, !open)}
            action={
              <span className="flex pr-2">
                <Arrows
                  id={groupId}
                  labels={{ [-1]: tSortable('up', { name }), 1: tSortable('down', { name }) }}
                  can={{ [-1]: at > 1, 1: at < sections.length - 1 }}
                  onMove={(dir) => moveGroup(groupId, name, dir)}
                />
              </span>
            }
          >
            {ids.length > 0 ? rowsOf(section, at) : <EmptyState variant="inline" title={t('empty')} />}
          </GroupCard>
        );
      })}
    </div>
  );
}
