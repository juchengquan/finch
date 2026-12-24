import { expect, test } from 'bun:test';
import { updateCopy } from './update-copy';

test('a copy an update made is told by its whole name', () => {
  expect(updateCopy('finch-2026-12-25T01-02-03Z.update.kept.finch.bak')).toEqual({ at: '2026-12-25T01-02-03Z', n: 1 });
  expect(updateCopy('finch-2026-12-25T01-02-03Z-12.update.kept.finch.bak')).toEqual({ at: '2026-12-25T01-02-03Z', n: 12 });
  for (const other of [
    'finch-2026-12-25T01-02-03Z.kept.finch.bak', 'finch-2026-12-25T01-02-03Z.finch.bak', 'finch-2026-12-25T01-02-03Z.switch.kept.finch.bak',
    'finch-2026-12-23-before-the-update.kept.finch.bak', 'finch-2026-12-23-before.update.kept.finch.bak', 'finch-mine.update.kept.finch.bak',
    'my-finch-2026-12-25T01-02-03Z.update.kept.finch.bak', 'finch-2026-12-25T01-02-03Z.update.kept.finch.bak.old', 'finch-2026-12-25T01-02-03Z.update.kept.finch.bak\n',
  ]) expect([other, updateCopy(other)]).toEqual([other, null]);
});
