// next-intl is given a time zone, or it reports ENVIRONMENT_FALLBACK in the log of every
// server that starts. It has nothing to use it for: finch formats its dates with `Intl`.

import { expect, test } from 'bun:test';
import { useTimeZone } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nProvider } from '@/components/i18n-provider';
import en from '@/shared/messages/en.json';
import zhCN from '@/shared/messages/zh-CN.json';

test('the provider has a time zone, the same on every server and in every browser', () => {
  const Zone = () => <>{useTimeZone()}</>;
  expect(renderToStaticMarkup(<I18nProvider><Zone /></I18nProvider>)).toBe('UTC');
});

test('no message has a date or a time for next-intl to format: it would be in UTC', () => {
  const found: string[] = [];
  const walk = (value: unknown, at: string) => {
    if (typeof value === 'string') { if (/\{\s*\w+\s*,\s*(date|time)\b/.test(value)) found.push(at); }
    else for (const [key, inner] of Object.entries(value as object)) walk(inner, `${at}.${key}`);
  };
  walk(en, 'en');
  walk(zhCN, 'zh-CN');
  expect(found).toEqual([]);
});
