import type { Exec } from '../../core/repo';
import type { MutationOutcome } from '../../core/locked-entries';
import type { ActionName, Args } from '@/shared/api/actions';
import { withTrimmedName } from '../_shared/trimmed-name';
import { I18nError } from '@/shared/i18n-error';
import { newId } from '@/shared/ids';
import {
  updateTag as qUpdateTag,
  deleteTag as qDeleteTag,
} from './queries';
import type { TagPatch } from '@/shared/types/tags';
import { repointBudgetFilter, repointTagRuleActions } from '../_shared/merge-refs';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

export const handlers = {
  createTag: async (exec, args: Args['createTag']) => {
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.tagName', {}, 'Tag name is required');
    await exec(
      "INSERT INTO tags (id,ledger_id,name,color,created_at,updated_at) VALUES (?,?,?,?,datetime('now'),datetime('now'))",
      [
        args.id ? str(args.id) : newId('tag'),
        str(args.ledgerId || 'personal'),
        name,
        args.color ? str(args.color) : null,
      ],
    );
  },
  updateTag: (exec, args: Args['updateTag']) => {
    const patch = withTrimmedName(args.patch as TagPatch | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) {
      throw new I18nError('error.required.tagName', {}, 'Tag name is required');
    }
    return qUpdateTag(exec, str(args.id), patch);
  },
  deleteTag: (exec, args: Args['deleteTag']) =>
    qDeleteTag(exec, str(args.id)),
  mergeTag: async (exec, args: Args['mergeTag']) => {
    const sourceId = str(args.sourceId);
    const targetId = str(args.targetId);
    await validateMerge(exec, sourceId, targetId);
    await mergeOne(exec, sourceId, targetId);
    await exec('DELETE FROM tags WHERE id = ?', [sourceId]);
  },
  mergeTags: async (exec, args: Args['mergeTags']) => {
    const sourceIds = Array.isArray(args.sourceIds) ? args.sourceIds.map(str) : [];
    const targetId = str(args.targetId);
    if (!sourceIds.length) {
      throw new I18nError('error.invalidArgs', {}, 'mergeTags requires at least one source');
    }
    for (const sourceId of sourceIds) await validateMerge(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await mergeOne(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await exec('DELETE FROM tags WHERE id = ?', [sourceId]);
  },
  copyTags: async (exec, args: Args['copyTags']) => ({
    skippedLocked: 0,
    count: await copyTagsReturningCount(exec, args),
  }),
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;

/** Guards for one source → target merge: not-self, both exist, same ledger.
 *  Read-only. Mirrors FinchCore `Tags.validateMerge`. */
async function validateMerge(exec: Exec, source: string, target: string): Promise<void> {
  if (source === target) {
    throw new I18nError('error.tag.mergeSelf', {}, 'Cannot merge a tag into itself');
  }
  const rows = new Map<string, string>();
  for (const id of [source, target]) {
    const [row] = await exec('SELECT ledger_id FROM tags WHERE id = ?', [id]);
    if (!row) throw new I18nError('error.notFound.tag', {}, 'Tag does not exist');
    rows.set(id, String(row.ledger_id));
  }
  if (rows.get(source) !== rows.get(target)) {
    throw new I18nError('error.tag.otherLedger', {}, 'Tag belongs to a different ledger');
  }
}

/** Repoint the entry_tags join (dedup via its composite PK), budget filters and
 *  rule tag actions from source to target. No guards, no delete: the caller's
 *  DELETE of the tag cascades the source's leftover join rows away. Mirrors
 *  FinchCore `Tags.mergeOne`. */
async function mergeOne(exec: Exec, source: string, target: string): Promise<void> {
  await exec(
    'INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) SELECT entry_id, ? FROM entry_tags WHERE tag_id = ?',
    [target, source],
  );
  await repointBudgetFilter(exec, 'tag_ids', source, target);
  await repointTagRuleActions(exec, source, target);
}


/** Additively copy tags from one ledger to another, deduping by lowercased
 *  name. `ids` (optional) restricts to those source tags. Returns how many
 *  rows were actually INSERTED: existing matches are reused, not duplicated.
 *  The dedup set is updated as rows are inserted, so two source tags differing
 *  only in case ("Food"/"food") collapse to one insert instead of both
 *  clearing a snapshot taken before the loop. Mirrors FinchCore
 *  `Tags.copyTagsReturningCount`. */
async function copyTagsReturningCount(exec: Exec, args: Args['copyTags']): Promise<number> {
  const from = str(args.fromLedgerId);
  const to = str(args.toLedgerId);
  const want = args.ids ? new Set(args.ids.map(str)) : null;
  const existing = new Set(
    (await exec('SELECT lower(name) AS name FROM tags WHERE ledger_id = ?', [to])).map((r) =>
      String(r.name),
    ),
  );
  let added = 0;
  for (const row of await exec('SELECT id, name, color FROM tags WHERE ledger_id = ?', [from])) {
    if (want && !want.has(String(row.id))) continue;
    const name = String(row.name).trim();
    if (!name || existing.has(name.toLowerCase())) continue;
    await exec(
      "INSERT INTO tags (id,ledger_id,name,color,created_at,updated_at) VALUES (?,?,?,?,datetime('now'),datetime('now'))",
      [newId('tag'), to, name, row.color == null ? null : String(row.color)],
    );
    existing.add(name.toLowerCase());
    added++;
  }
  return added;
}
