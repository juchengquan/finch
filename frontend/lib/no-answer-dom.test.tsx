// What is said when no answer of finch's came, wherever a page shows it by itself: a change may
// have been made, so check before doing it again; what only reads can be tried again. (The
// forms with words of their own are in their own tests, a refused save in
// store-hydration-dom.test.tsx.)

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { StoreHydration } from '@/components/store-hydration';
import { RateControls } from '@/components/rate-controls';
import { AddRateDialog } from '@/components/exchange-rate-dialogs';
import { useUndoToast } from '@/components/use-undo-toast';
import { useRateUpdates } from '@/components/use-rate-updates';
import en from '@/shared/messages/en.json';
import { ForeignAnswer } from './answer.fixtures';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';
import { _setWaitsForTests } from './reach';

const dom = setupDom();
const consoleError = console.error;
// A download is a read: it is tried again, for a minute, before anything is said.
beforeEach(() => { console.error = () => {}; _setWaitsForTests({ retryDelaysMs: [] }); });
afterEach(() => { console.error = consoleError; _setWaitsForTests(null); });

const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent ?? '';
const press = (name: string | RegExp) => {
  const found = [...document.querySelectorAll('button')].filter((b) => (typeof name === 'string' ? nameOf(b) === name : name.test(nameOf(b)))).at(-1);
  if (!found) throw new Error(`no button ${name}`);
  return dom.click(found);
};
const backup = { name: 'finch-1.finch.bak', createdAt: '2026-12-20T10:00:00.000Z', size: 1000, kept: false };
const rates = { allowed: true, auto: false, held: [], lastUpdated: null, lastFailed: null };
/** What the page needs to be drawn; nothing else is answered. */
const DRAWN: Record<string, () => Response> = {
  'GET backups': () => Response.json({ backups: [backup], failedAt: null }),
  'GET rates': () => Response.json(rates),
};
const t = en.settings.backups;
const io = en.settings.importExport;
const backups = async () => { const { default: Page } = await import('@/app/(main)/settings/backups/page'); return <Page />; };
const importExport = async () => { const { default: Page } = await import('@/app/(main)/settings/import-export/page'); return <Page />; };
const menu = (item: string) => {
  const actions = [...document.querySelectorAll('button')].map(nameOf).find((name) => name.startsWith('Actions for the backup of'))!;
  return pressMenuItem(dom, document, actions, item);
};
function Undo() {
  const offer = useUndoToast();
  return <button onClick={() => offer({ message: 'Deleted', count: 1, undo: 'token' })}>Offer</button>;
}

interface Case {
  page: () => Promise<React.ReactElement>;
  does: () => Promise<unknown>;
  asks: string;
  says: string;
  answers?: Record<string, () => Response>;
}
const CHECK = en.error.checkFirst;
const AGAIN = en.error.noAnswer;
const CASES: Record<string, Case> = {
  'a backup made': { page: backups, does: () => press(t.now.button), asks: 'POST backups', says: CHECK },
  'a backup deleted': { page: backups, does: async () => { await menu(en.common.delete); await press(en.common.delete); }, asks: `DELETE backups/${backup.name}`, says: CHECK },
  // The whole ledger may be another one by now.
  'a restore': { page: backups, does: async () => { await press(/^Restore the backup of/); await press(t.restore.confirm); }, asks: 'POST restore-backup', says: CHECK },
  'an import': { page: importExport, does: async () => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'other.finch')] });
    await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await press(io.import.confirm);
  }, asks: 'POST import', says: CHECK },
  '“Upgrade anyway”': {
    page: async () => <StoreHydration />, does: () => press(en.ledgerNotice.upgradeAnyway), asks: 'POST upgrade-anyway', says: CHECK,
    answers: Object.fromEntries(['POST mutate', 'GET state'].map((what) => [what, () => Response.json({ error: { code: 'error.ledgerRefused.loweredHeld', params: { count: 1 }, message: 'x' } }, { status: 409 })])),
  },
  'the switch of the exchange rates': { page: async () => <RateControls />, does: async () => dom.click(document.querySelector('[role="switch"]')!), asks: 'PUT rates', says: CHECK },
  // Fetching them twice is as good as once.
  'the rates fetched now': { page: async () => <RateControls />, does: () => press(en.exchangeRates.auto.refreshButton), asks: 'POST rates', says: AGAIN },
  'the rates of a currency switched on': { page: async () => { const { default: Page } = await import('@/app/(main)/settings/currencies/page'); return <Page />; },
    does: async () => {
      await dom.click(document.querySelector('[role="switch"][aria-label*="JPY"], [role="switch"][aria-label*="Yen"]')!);
      await act(async () => { await Bun.sleep(40); }); // the switch is saved first
    }, asks: 'POST rates', says: AGAIN },
  // It has a button to ask again, which is safe: an undo is done once.
  'an undo': { page: async () => <Undo />, does: async () => {
    await press('Offer');
    const { toast } = await import('sonner');
    const { action } = toast.getToasts().at(-1) as unknown as { action: { onClick: (e: unknown) => void } };
    await act(async () => { action.onClick({ preventDefault() {} }); await Bun.sleep(20); });
  }, asks: 'POST mutate', says: AGAIN },

  'a backup downloaded': { page: backups, does: () => menu(en.common.download), asks: `GET backups/${backup.name}`, says: AGAIN },
  'the ledger downloaded': { page: importExport, does: () => press(io.db.button), asks: 'GET export', says: AGAIN },
  'the transactions downloaded': { page: importExport, does: () => press(io.csv.button), asks: 'GET export/transactions', says: AGAIN },
  'the report downloaded': { page: importExport, does: async () => { await press(io.pdf.button); await press(io.pdf.confirm); }, asks: 'GET export/report', says: AGAIN },
};

for (const [name, { page, does, asks, says, answers = {} }] of Object.entries(CASES)) {
  test(`${name}: ${says === CHECK ? 'it may have been done, so check first' : 'try again'}`, async () => {
    const { toast } = await import('sonner');
    for (const none of [() => new ForeignAnswer(null, { status: 502 }), () => { throw new TypeError('Failed to fetch'); }]) {
      let asked = 0;
      dom.setStore({ transactions: [makeTx()], trackedCurrencies: [] });
      useRateUpdates.setState({ status: rates as never });
      dom.serve((path, init) => {
        const what = `${init?.method ?? 'GET'} ${path.replace(/[?].*/, '')}`;
        const answer = { ...DRAWN, ...answers }[what];
        if (answer) return answer();
        if (what === asks) asked += 1;
        return none();
      });
      toast.dismiss();
      const before = toast.getToasts().length;
      await dom.render(await page());
      await dom.flush();
      asked = 0;
      await does();
      await dom.flush();
      const said = toast.getToasts().slice(before).at(-1) as { title?: unknown; description?: unknown } | undefined;
      expect([asked, [said?.title, said?.description].filter((x) => x === CHECK || x === AGAIN)]).toEqual([1, [says]]);
    }
  });
}

test('a typed exchange rate: it may be saved, so check first', async () => {
  dom.setStore();
  dom.serve(() => new ForeignAnswer(null, { status: 502 }));
  await dom.render(<AddRateDialog currency="EUR" open onOpenChange={() => {}} />);
  await dom.type(document.querySelector('input[inputmode="decimal"]')!, '1.1');
  await press(en.common.save);
  await dom.flush();
  expect(document.body.textContent).toContain(CHECK);
});

test('an export of Insights: said in words, and try again', async () => {
  const { InsightsBreakdown } = await import('@/components/insights-breakdown');
  dom.setStore({ transactions: [makeTx()] });
  dom.serve(() => new ForeignAnswer(null, { status: 502 }));
  await dom.render(<InsightsBreakdown />);
  await press(/CSV/);
  await dom.flush();
  const { toast } = await import('sonner');
  expect(toast.getToasts().at(-1)).toMatchObject({ title: en.insights.breakdown.exportFailure, description: AGAIN });
});
