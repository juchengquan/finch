import { test, expect } from 'bun:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { PillGroup } from '@/components/ui/pill-group';
import { StatusBadge } from '@/components/ui/status-badge';

test('PillGroup defaults to plain toggle buttons, not tab roles', () => {
  const html = renderToStaticMarkup(
    <PillGroup
      aria-label="View"
      items={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]}
      value="a"
      onChange={() => {}}
    />,
  );
  expect(html).not.toContain('role="tablist"');
  expect(html).not.toContain('role="tab"');
  expect(html).not.toContain('aria-selected');
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain('aria-pressed="false"');
});

test('PillGroup opts into tab semantics only when asked', () => {
  const html = renderToStaticMarkup(
    <PillGroup
      aria-label="View"
      items={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]}
      value="b"
      onChange={() => {}}
      semantics="tabs"
    />,
  );
  expect(html).toContain('role="tablist"');
  expect(html).toContain('role="tab"');
  expect(html).toContain('aria-selected="true"');
  expect(html).not.toContain('aria-pressed');
});

test('StatusBadge gives upcoming its own styling, distinct from done', () => {
  const messages = { badges: { pending: 'Pending', upcoming: 'Upcoming', done: 'Done' } };
  const render = (status: 'pending' | 'done' | 'upcoming') =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <StatusBadge status={status} />
      </NextIntlClientProvider>,
    );
  const done = render('done');
  const upcoming = render('upcoming');
  const pending = render('pending');
  expect(upcoming).toContain('text-primary');
  expect(done).toContain('text-secondary-foreground');
  expect(upcoming).not.toBe(done);
  expect(pending).toContain('text-warning');
});
