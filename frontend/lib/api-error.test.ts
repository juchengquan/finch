import { expect, test } from 'bun:test';
import { errorMessage, errorResponse } from './api-error';
import { I18nError } from '@/shared/i18n-error';

test('an engine refusal (I18nError) is a 400 that keeps its code; anything else is a 500', async () => {
  const refused = errorResponse(new I18nError('error.unknownAction', { action: 'x' }, 'Unknown action "x"'));
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({
    error: { code: 'error.unknownAction', params: { action: 'x' }, message: 'Unknown action "x"' },
  });

  const fault = errorResponse(new Error('disk full'));
  expect(fault.status).toBe(500);
  expect(await fault.json()).toEqual({ error: { message: 'disk full' } });
});

test('errorMessage sends the same { error: { message } } shape', async () => {
  const r = errorMessage('Missing action', 400);
  expect(r.status).toBe(400);
  expect(await r.json()).toEqual({ error: { message: 'Missing action' } });
});

test('a ledger finch refused answers with its own status, whatever the route asked for', async () => {
  const { LedgerRefusedError, LedgerBusyError, ImportRefusedError } = await import('./db/core/refusal');
  const { ledgerUnavailableResponse } = await import('./api-error');
  const refused = new LedgerRefusedError('needsNewerApp', { kind: 'preDoubleEntry' }, '2027-01-10T00:00:00Z');
  const r = errorResponse(refused, 400);
  expect(r.status).toBe(409);
  expect(await r.json()).toEqual({
    error: {
      code: 'error.ledgerRefused.needsNewerApp',
      params: { floor: '2027-01-10T00:00:00Z' },
      message: refused.message,
    },
  });
  expect(errorResponse(new LedgerBusyError()).status).toBe(503);
  expect(errorResponse(new ImportRefusedError('noLedger'), 400).status).toBe(400);

  // Routes that otherwise answer a generic 500 pass these two through.
  expect(ledgerUnavailableResponse(refused)?.status).toBe(409);
  expect(ledgerUnavailableResponse(new LedgerBusyError())?.status).toBe(503);
  expect(ledgerUnavailableResponse(new ImportRefusedError('noLedger'))).toBeNull();
  expect(ledgerUnavailableResponse(new Error('disk full'))).toBeNull();
});
