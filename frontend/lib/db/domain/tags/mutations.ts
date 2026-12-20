import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '../_args';
import { I18nError } from '@/lib/i18n-error';
import { newId } from '../_shared/ids';
import {
  updateTag as qUpdateTag,
  deleteTag as qDeleteTag,
} from './queries';
import type { TagPatch } from './types';
import { repointBudgetFilter, repointTagRuleActions } from '../_shared/merge-refs';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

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
    const patch = (args.patch ?? {}) as TagPatch;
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
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;

/** Guards for one source → target merge: not-self, both exist. Read-only.
 *  Mirrors FinchCore `Tags.validateMerge`. */
async function validateMerge(exec: Exec, source: string, target: string): Promise<void> {
  if (source === target) {
    throw new I18nError('error.tag.mergeSelf', {}, 'Cannot merge a tag into itself');
  }
  for (const id of [source, target]) {
    if ((await exec('SELECT 1 FROM tags WHERE id = ?', [id])).length === 0) {
      throw new I18nError('error.notFound.tag', {}, 'Tag does not exist');
    }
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
