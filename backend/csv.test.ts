import { test, expect } from 'bun:test';
import { toCsv } from '@/backend/csv';

test('toCsv writes a header + CRLF rows', () => {
  const out = toCsv(
    [{ a: '1', b: 'x' }, { a: '2', b: 'y' }],
    [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }],
  );
  expect(out).toBe('A,B\r\n1,x\r\n2,y\r\n');
});

test('toCsv escapes commas, quotes and newlines; blanks null/undefined', () => {
  const out = toCsv(
    [{ name: 'Doe, John', note: 'say "hi"', extra: 'line1\nline2', missing: null }],
    [
      { key: 'name', label: 'Name' },
      { key: 'note', label: 'Note' },
      { key: 'extra', label: 'Extra' },
      { key: 'missing', label: 'Missing' },
    ],
  );
  expect(out).toBe('Name,Note,Extra,Missing\r\n"Doe, John","say ""hi""","line1\nline2",\r\n');
});

test('toCsv prefixes cells starting with =, +, - or @ with a quote so spreadsheets keep them as text', () => {
  const out = toCsv(
    [{ a: '=SUM(A1:A2)', b: '+1', c: '-1', d: '@cmd', e: 'plain', f: '=1,2' }],
    [
      { key: 'a', label: 'A' },
      { key: 'b', label: 'B' },
      { key: 'c', label: 'C' },
      { key: 'd', label: 'D' },
      { key: 'e', label: 'E' },
      { key: 'f', label: 'F' },
    ],
  );
  expect(out).toBe("A,B,C,D,E,F\r\n'=SUM(A1:A2),'+1,'-1,'@cmd,plain,\"'=1,2\"\r\n");
});

test('toCsv leaves numeric columns untouched, including negative amounts', () => {
  const out = toCsv(
    [{ amount: -20, amountBase: -20, label: '-free text', note: '=not formula' }],
    [
      { key: 'amount', label: 'Amount' },
      { key: 'amountBase', label: 'Amount (base)' },
      { key: 'label', label: 'Label' },
      { key: 'note', label: 'Note' },
    ],
  );
  expect(out).toBe("Amount,Amount (base),Label,Note\r\n-20,-20,'-free text,'=not formula\r\n");
});
