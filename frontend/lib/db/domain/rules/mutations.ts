import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '../_args';
import { I18nError } from '@/lib/i18n-error';
import { newId } from '../_shared/ids';
import { applyRuleLegs } from '../../core/entries';
import { resolveCounterpartyIdByName } from '../counterparties/queries';
import { applyRules, appliedRuleIdsWhere } from '@/lib/rules/engine';
import { canRekind, pruneRulePatch } from '../../core/rule-refs';
import { txTouches, mergeTouches } from '../_shared/tx-touches';
import { invalidateRollover } from '@/lib/budgets/rollover';
import { roundToMinorUnits } from '@/lib/round';
import {
  createRule as qCreateRule,
  updateRule as qUpdateRule,
  deleteRule as qDeleteRule,
  markRuleApplied,
  rowToRule,
} from './queries';
import type { RulePatchInput } from './types';
import type { Action, Condition, NewRule } from '@/lib/rules/types';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

const str = (v: unknown) => String(v);

export const handlers = {
  createRule: (exec, args: Args['createRule']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const condition = args.condition as Condition;
    const actions = (Array.isArray(args.actions) ? args.actions : []) as Action[];
    if (!condition) throw new I18nError('error.required.ruleCondition', {}, 'Rule condition is required');
    const input: NewRule = {
      ledgerId,
      name: args.name == null ? null : str(args.name),
      priority: args.priority != null ? Number(args.priority) : 100,
      condition,
      actions,
      isActive: args.isActive !== false,
      runOnEdit: args.runOnEdit === true,
    };
    const id = args.id ? str(args.id) : newId('rule');
    return qCreateRule(exec, id, input);
  },
  updateRule: (exec, args: Args['updateRule']) => {
    const patch = (args.patch ?? {}) as RulePatchInput;
    return qUpdateRule(exec, str(args.id), patch);
  },
  deleteRule: (exec, args: Args['deleteRule']) =>
    qDeleteRule(exec, str(args.id)),
  backfillRule: async (exec, args: Args['backfillRule']) => {
    const ruleId = str(args.id);
    const ruleRows = await exec('SELECT * FROM rules WHERE id = ?', [ruleId]);
    if (!ruleRows.length) throw new I18nError('error.notFound.rule', {}, 'Rule not found');
    const rule = rowToRule(ruleRows[0]);
    const [ledgerRow] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [rule.ledgerId]);
    const base = String(ledgerRow?.base_currency ?? 'USD');
    // One synthetic Tx per entry (never one per account leg), and the category
    // comes from the entry's category posting(s), matching postEntry/edit.
    const entryRows = await exec(
      `SELECT id, ledger_id, date, time, description, kind, notes, counterparty_id,
              applied_rule_ids, refunded_entry_id, reviewed_at
         FROM entries
        WHERE ledger_id = ? AND status = 'confirmed'
          AND kind IN ('income', 'expense', 'refund')`,
      [rule.ledgerId],
    );
    let matched = 0;
    for (const r of entryRows) {
      const entryId = String(r.id);
      const legRows = await exec(
        `SELECT account_id, category_id, amount, amount_base, currency
           FROM postings WHERE entry_id = ? ORDER BY sort_order`,
        [entryId],
      );
      const acctLegs = legRows.filter((l) => l.account_id != null);
      if (!acctLegs.length) continue;
      const plainCatRows = await exec(
        `SELECT p.category_id FROM postings p
          WHERE p.entry_id = ? AND p.account_id IS NULL
            AND (p.category_id IS NULL OR (
              SELECT c.kind FROM categories c WHERE c.id = p.category_id
            ) != 'equity')
          ORDER BY p.sort_order`,
        [entryId],
      );
      const legCcys = new Set(acctLegs.map((l) => String(l.currency)));
      const sharedCcy = legCcys.size === 1 ? String(acctLegs[0].currency) : undefined;
      const nativeCcy = sharedCcy ?? base;
      const acctTotal = roundToMinorUnits(
        acctLegs.reduce((sum, l) => sum + Number(l.amount), 0), nativeCcy);
      const acctTotalBase = roundToMinorUnits(
        acctLegs.reduce((sum, l) => sum + Number(l.amount_base), 0), base);
      const largest = acctLegs.reduce((best, l) =>
        Math.abs(Number(l.amount_base)) > Math.abs(Number(best.amount_base)) ? l : best);
      const tagRows = await exec('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [entryId]);
      const tx = {
        id: entryId,
        merchant: String(r.description ?? ''),
        category: plainCatRows[0]?.category_id == null ? null : String(plainCatRows[0].category_id),
        amount: acctTotalBase,
        nativeAmount: sharedCcy != null ? acctTotal : acctTotalBase,
        currency: sharedCcy ?? base,
        account: String(largest.account_id),
        date: String(r.date),
        time: r.time == null ? undefined : String(r.time),
        note: r.notes == null ? undefined : String(r.notes),
        pending: false,
        kind: r.kind == null ? undefined : (String(r.kind) as 'income' | 'expense' | 'transfer' | 'adjustment' | 'refund'),
        ledgerId: String(r.ledger_id),
        refundedTransactionId: r.refunded_entry_id == null ? undefined : String(r.refunded_entry_id),
        counterpartyId: r.counterparty_id == null ? undefined : String(r.counterparty_id),
        tags: tagRows.map((t) => String(t.tag_id)),
      };
      // A purchase paid from several accounts carries exactly one category leg
      // by design: the engine drops `split` there and the leg rewrite below is
      // skipped (header fields and tags still apply). A batch backfill should
      // skip what it cannot safely do, not abort (mirrored on iOS).
      const patch = applyRules(tx, [rule], { allowSplits: acctLegs.length <= 1 });
      if (!patch.appliedRuleIds.includes(rule.id)) continue;
      matched++;
      await pruneRulePatch(exec, patch, rule.ledgerId);
      if (patch.kind !== undefined && !(await canRekind(exec, tx.id, patch.kind))) delete patch.kind;

      const beforeTags = new Set(tx.tags);
      const beforeDesc = String(r.description ?? '');
      const beforeNote = r.notes == null ? null : String(r.notes);
      const beforeKind = String(r.kind);
      const beforeCp = r.counterparty_id == null ? null : String(r.counterparty_id);
      const beforeReviewed = r.reviewed_at != null;

      const finalDesc = patch.merchant !== undefined ? patch.merchant : beforeDesc;
      let finalCp: string | null = beforeCp;
      if (patch.counterpartyId !== undefined) finalCp = patch.counterpartyId;
      if (patch.merchant !== undefined) finalCp = await resolveCounterpartyIdByName(exec, patch.merchant);
      const finalNote = patch.note !== undefined ? patch.note : beforeNote;
      const finalKind = patch.kind !== undefined ? String(patch.kind) : beforeKind;
      const descChanged = patch.merchant !== undefined && finalDesc !== beforeDesc;
      const cpChanged = finalCp !== beforeCp
        && (patch.counterpartyId !== undefined || patch.merchant !== undefined);
      const noteChanged = patch.note !== undefined && finalNote !== beforeNote;
      const kindChanged = patch.kind !== undefined && finalKind !== beforeKind;
      const reviewedChanged = patch.reviewed === true && !beforeReviewed;
      const tagsAdded = new Set((patch.tagIdsAdd ?? []).filter((id) => !beforeTags.has(id)));
      const tagsRemoved = new Set((patch.tagIdsRemove ?? []).filter((id) => beforeTags.has(id)));

      // A new category, split or kind moves this entry's spend from one budget
      // to another. A cached rollover over its period is stale on both sides,
      // so capture what it touches before the change and invalidate the union
      // after, as updateTransaction does. Mirrored in FinchCore Rules.backfill.
      const mightMoveSpend = patch.kind !== undefined || patch.categoryId !== undefined
        || patch.splits !== undefined;
      const touchedBefore = mightMoveSpend ? await txTouches(exec, tx.id) : null;

      // Leg-changing actions (category / splits), same as the insert path.
      let legMode: 'category' | 'splits' | null = null;
      if (acctLegs.length <= 1 && (patch.categoryId !== undefined || patch.splits !== undefined)) {
        legMode = await applyRuleLegs(exec, tx.id, rule.ledgerId, patch);
      }

      const effectiveIds = appliedRuleIdsWhere(patch, (a) => {
        switch (a.type) {
          case 'set_merchant': return descChanged;
          case 'set_note': return noteChanged;
          case 'set_kind': return kindChanged;
          case 'set_counterparty': return cpChanged;
          case 'add_tag': return tagsAdded.has(a.tagId);
          case 'remove_tag': return tagsRemoved.has(a.tagId);
          case 'mark_reviewed': return reviewedChanged;
          case 'set_category': return legMode === 'category';
          case 'split': return legMode === 'splits';
        }
      });
      if (effectiveIds.length === 0) continue;

      const sets: string[] = [];
      const bind: (string | number | null)[] = [];
      if (descChanged) { sets.push('description = ?'); bind.push(finalDesc); }
      if (cpChanged) { sets.push('counterparty_id = ?'); bind.push(finalCp); }
      if (noteChanged) { sets.push('notes = ?'); bind.push(finalNote); }
      if (kindChanged) { sets.push('kind = ?'); bind.push(finalKind); }
      if (reviewedChanged) { sets.push("reviewed_at = datetime('now')"); }

      const prevRuleIds: string[] = (() => {
        if (r.applied_rule_ids == null) return [];
        try {
          const v = JSON.parse(String(r.applied_rule_ids));
          return Array.isArray(v) ? v.map(String) : [];
        } catch {
          return [];
        }
      })();
      for (const id of effectiveIds) if (!prevRuleIds.includes(id)) prevRuleIds.push(id);
      sets.push('applied_rule_ids = ?');
      bind.push(JSON.stringify(prevRuleIds));
      sets.push("updated_at = datetime('now')");
      bind.push(tx.id);
      await exec(`UPDATE entries SET ${sets.join(', ')} WHERE id = ?`, bind);

      for (const tagId of tagsAdded) {
        await exec(
          'INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)',
          [tx.id, tagId],
        );
      }
      for (const tagId of tagsRemoved) {
        await exec(
          'DELETE FROM entry_tags WHERE entry_id = ? AND tag_id = ?',
          [tx.id, tagId],
        );
      }

      if (kindChanged || legMode !== null) {
        const merged = mergeTouches(touchedBefore, await txTouches(exec, tx.id));
        if (merged) {
          await invalidateRollover(
            exec,
            { categoryIds: merged.categoryIds, accountIds: merged.accountIds },
            merged.earliestDate,
          );
        }
      }
    }
    await markRuleApplied(exec, rule.id);
    void matched;
    return;
  },
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
