// Tags a form offers to add along with the transaction it saves.
import type { Exec } from '../../core/repo';
import { handlers as tags } from '../tags/mutations';

/** Creates the ones the ledger doesn't have and returns the ids of all of them. A
 *  name that is there already, in any case, or an id from an earlier try gives that
 *  tag instead of a second one. */
export async function ensureTags(exec: Exec, ledgerId: string, wanted: readonly { id: string; name: string }[] = []): Promise<string[]> {
  const ids: string[] = [];
  for (const tag of wanted) {
    const [had] = await exec(
      'SELECT id FROM tags WHERE id = ? OR (ledger_id = ? AND name = ? COLLATE NOCASE) LIMIT 1',
      [tag.id, ledgerId, tag.name.trim()],
    );
    if (!had) await tags.createTag(exec, { id: tag.id, ledgerId, name: tag.name });
    ids.push(had ? String(had.id) : tag.id);
  }
  return ids;
}
