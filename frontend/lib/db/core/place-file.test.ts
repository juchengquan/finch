// Naming a finished file: a link where the drive has them, a synced copy where it
// doesn't. The drive is faked, since the Mac's own disk always has links.

import { expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { placeFile, type PlaceOps } from './place-file';

const errno = (code: string) => Object.assign(new Error(code), { code });

/** Records what was asked of it; `link` and `copy` do what `link`/`copy` say. */
function fake(behaviour: { link?: () => Promise<void>; copy?: () => Promise<void> } = {}): PlaceOps & { done: string[] } {
  const done: string[] = [];
  return {
    done,
    link: async () => { done.push('link'); await behaviour.link?.(); },
    copy: async () => { done.push('copy'); await behaviour.copy?.(); },
    remove: async () => { done.push('remove'); },
    sync: async () => { done.push('sync'); },
  };
}

test('a link when the drive has them: nothing is copied', async () => {
  const ops = fake();
  await placeFile('partial', 'named', ops);
  expect(ops.done).toEqual(['link']);
});

test('a drive without links gets a synced copy instead', async () => {
  for (const code of ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS']) {
    const ops = fake({ link: async () => { throw errno(code); } });
    await placeFile('partial', 'named', ops);
    expect({ code, done: ops.done }).toEqual({ code, done: ['link', 'copy', 'sync'] });
  }
});

test('a name that is taken is not overwritten', async () => {
  const ops = fake({ link: async () => { throw errno('EEXIST'); } });
  await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(ops.done).toEqual(['link']);
});

test('any other failure is the failure, not a reason to copy', async () => {
  for (const code of ['EACCES', 'ENOSPC', 'EIO']) {
    const ops = fake({ link: async () => { throw errno(code); } });
    await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code });
    expect(ops.done).toEqual(['link']);
  }
});

test('a copy that fails leaves nothing under the name', async () => {
  const ops = fake({ link: async () => { throw errno('ENOTSUP'); }, copy: async () => { throw errno('ENOSPC'); } });
  await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code: 'ENOSPC' });
  expect(ops.done).toEqual(['link', 'copy', 'remove']);
});

test('a copy that finds the name taken removes nothing', async () => {
  const ops = fake({ link: async () => { throw errno('ENOTSUP'); }, copy: async () => { throw errno('EEXIST'); } });
  await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(ops.done).toEqual(['link', 'copy']);
});

test('on a real folder the file is there under its name, and the name is never taken twice', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-place-'));
  try {
    const from = path.join(dir, 'partial');
    const to = path.join(dir, 'named');
    await fs.writeFile(from, 'hello');
    await placeFile(from, to);
    expect(await fs.readFile(to, 'utf8')).toBe('hello');
    await expect(placeFile(from, to)).rejects.toMatchObject({ code: 'EEXIST' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
