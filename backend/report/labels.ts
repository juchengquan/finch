// The PDF report's labels, in the app's message catalogs (the `report`
// namespace) so they live with every other translated string. The report is
// rendered on the server, outside React, so this is a plain lookup instead of
// next-intl's hook; the caller passes the active UI locale down as a query
// parameter.
//
// Plural forms pick a key in code (pendingOne / pendingMany) rather than using
// ICU, so the renderer needs no i18n runtime.

import en from '@/shared/messages/en.json';
import zhCN from '@/shared/messages/zh-CN.json';

export type ReportLocale = 'en' | 'zh-CN';

export const REPORT_LOCALES: readonly ReportLocale[] = ['en', 'zh-CN'];

/** Anything Chinese is served the zh-CN catalog; everything else English. */
export function normalizeReportLocale(value: string | null | undefined): ReportLocale {
  return value && value.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export type ReportLabels = typeof en.report;

export function reportLabels(locale: string | null | undefined): ReportLabels {
  return (normalizeReportLocale(locale) === 'zh-CN' ? zhCN.report : en.report) as ReportLabels;
}

/** `{name}` placeholders, the one bit of ICU the labels use. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    vars[key] === undefined ? whole : String(vars[key]),
  );
}
