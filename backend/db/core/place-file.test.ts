// Naming a finished file: a link where the drive has them, and where it doesn't
// (ExFAT, some network drives) a name reserved empty with the synced partial renamed
// over it. The drive is faked, except for the last tests, which use a real folder.

import { expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { placeFile, realPlace, type PlaceOps } from './place-file';

const errno = (code: string) => Object.assign(new Error(code), { code });

/** Records what was asked of it; each op does what `behaviour` says. */
function fake(behaviour: { link?: () => Promise<void>; reserve?: () => Promise<void>; rename?: () => Promise<void> } = {}): PlaceOps & { done: string[] } {
  const done: string[] = [];
  return {
    done,
    link: async () => { done.push('link'); await behaviour.link?.(); },
    reserve: async () => { done.push('reserve'); await behaviour.reserve?.(); },
    rename: async () => { done.push('rename'); await behaviour.rename?.(); },
    remove: async () => { done.push('remove'); },
  };
}

test('a link when the drive has them: nothing is copied or renamed', async () => {
  const ops = fake();
  await placeFile('partial', 'named', ops);
  expect(ops.done).toEqual(['link']);
});

test('a drive without links reserves the name empty, then renames the synced partial over it', async () => {
  for (const code of ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS']) {
    const ops = fake({ link: async () => { throw errno(code); } });
    await placeFile('partial', 'named', ops);
    expect({ code, done: ops.done }).toEqual({ code, done: ['link', 'reserve', 'rename'] });
  }
});

test('a name that is taken is not overwritten', async () => {
  const ops = fake({ link: async () => { throw errno('EEXIST'); } });
  await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(ops.done).toEqual(['link']);
});

test('any other failure is the failure, not a reason for the drive without links', async () => {
  for (const code of ['EACCES', 'ENOSPC', 'EIO']) {
    const ops = fake({ link: async () => { throw errno(code); } });
    await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code });
    expect(ops.done).toEqual(['link']);
  }
});

test('a reservation that fails removes nothing: the name may not be this call’s', async () => {
  for (const code of ['EEXIST', 'EACCES', 'ENOSPC']) {
    const ops = fake({ link: async () => { throw errno('ENOTSUP'); }, reserve: async () => { throw errno(code); } });
    await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code });
    expect(ops.done).toEqual(['link', 'reserve']);
  }
});

test('a rename that fails removes the empty reservation this call made', async () => {
  for (const code of ['ENOSPC', 'EIO']) {
    const ops = fake({ link: async () => { throw errno('ENOTSUP'); }, rename: async () => { throw errno(code); } });
    await expect(placeFile('partial', 'named', ops)).rejects.toMatchObject({ code });
    expect(ops.done).toEqual(['link', 'reserve', 'rename', 'remove']);
  }
});

test('a drive that refuses to rename over the reservation is a failure, not a name that is taken', async () => {
  const ops = fake({ link: async () => { throw errno('ENOTSUP'); }, rename: async () => { throw errno('EEXIST'); } });
  const err = await placeFile('partial', 'named', ops).then(() => null, (e: NodeJS.ErrnoException) => e);
  expect(err?.message).toContain("can't rename over named");
  expect(err?.code).toBeUndefined();
  expect(ops.done).toEqual(['link', 'reserve', 'rename', 'remove']);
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

test('on a real folder without links the partial is moved into the reserved name, and an existing file is left alone', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-place-'));
  try {
    const ops: PlaceOps = { ...realPlace, link: async () => { throw errno('ENOTSUP'); } };
    const from = path.join(dir, 'partial');
    const to = path.join(dir, 'named');
    await fs.writeFile(from, 'hello');
    await placeFile(from, to, ops);
    expect(await fs.readFile(to, 'utf8')).toBe('hello');
    await expect(fs.stat(from)).rejects.toMatchObject({ code: 'ENOENT' });
    // A second file does not overwrite the name, and stays where it was.
    const other = path.join(dir, 'other');
    await fs.writeFile(other, 'other');
    await expect(placeFile(other, to, ops)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(to, 'utf8')).toBe('hello');
    expect(await fs.readFile(other, 'utf8')).toBe('other');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
