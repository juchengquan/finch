// The SQL text rules the contract compares by (plans/2026-12-15-contract-and-versions-design.md
// §6.4, §6.5). FinchCore's ContractSQL.swift implements the same rules, character
// for character: the shape fingerprints both engines compute must be byte-equal,
// so every rule here is written over ASCII only and copies any other character
// through unchanged. Imports nothing generated (contract/tools/generate.ts uses it).

const WS = new Set([' ', '\t', '\n', '\r', '\f', '\v']);
const TIGHT = new Set(['(', ')', ',', ';']);
const SIMPLE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Normalise SQL for comparison:
 * - comments (`-- …` to end of line, `/* … *\/`) are removed;
 * - a double-quoted identifier that needs no quotes loses them
 *   (SQLite writes `"entries"` back after a RENAME);
 * - each run of ASCII whitespace becomes one space, and none is kept beside
 *   `(`, `)`, `,` or `;`, nor at either end;
 * - a leading `CREATE … IF NOT EXISTS` loses its `IF NOT EXISTS`.
 * String literals are copied exactly.
 */
export function normaliseSql(sql: string): string {
  let out = '';
  let pendingSpace = false;
  const emit = (s: string) => {
    if (pendingSpace && out.length > 0 && !TIGHT.has(out[out.length - 1]) && !TIGHT.has(s[0])) out += ' ';
    pendingSpace = false;
    out += s;
  };
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++;
      pendingSpace = true;
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      pendingSpace = true;
    } else if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { j += 2; continue; }
          break;
        }
        j++;
      }
      emit(sql.slice(i, Math.min(j + 1, n)));
      i = j + 1;
    } else if (c === '"') {
      let j = i + 1;
      let name = '';
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') { name += '"'; j += 2; continue; }
          break;
        }
        name += sql[j];
        j++;
      }
      emit(SIMPLE_IDENT.test(name) ? name : sql.slice(i, Math.min(j + 1, n)));
      i = j + 1;
    } else if (WS.has(c)) {
      pendingSpace = true;
      i++;
    } else {
      emit(c);
      i++;
    }
  }
  return dropIfNotExists(out);
}

const CREATE_PREFIX = /^(CREATE (?:UNIQUE |VIRTUAL |TEMP |TEMPORARY )?(?:TABLE|INDEX|TRIGGER|VIEW) )IF NOT EXISTS /i;

function dropIfNotExists(s: string): string {
  const m = CREATE_PREFIX.exec(s);
  return m ? m[1] + s.slice(m[0].length) : s;
}

const IDENT_CHAR = /[A-Za-z0-9_$]/;

/**
 * Every CHECK clause of a CREATE TABLE statement, normalised, as
 * `CHECK(<expression>)`. Comments are gone before the search, so a comment
 * quoting a CHECK never matches (§6.4).
 */
export function checkClauses(createTableSql: string): string[] {
  const s = normaliseSql(createTableSql);
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      i = skipLiteral(s, i);
      continue;
    }
    if (asciiUpper(s.slice(i, i + 5)) === 'CHECK' && (i === 0 || !IDENT_CHAR.test(s[i - 1]))) {
      let j = i + 5;
      if (s[j] === ' ') j++;
      if (s[j] === '(') {
        const end = matchParen(s, j);
        out.push('CHECK' + s.slice(j, end + 1));
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** Uppercase ASCII letters only, as FinchCore does. */
function asciiUpper(s: string): string {
  return s.replace(/[a-z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 32));
}

function skipLiteral(s: string, i: number): number {
  let j = i + 1;
  while (j < s.length) {
    if (s[j] === "'") {
      if (s[j + 1] === "'") { j += 2; continue; }
      return j + 1;
    }
    j++;
  }
  return s.length;
}

/** Index of the `)` closing the `(` at `open`, skipping string literals. */
function matchParen(s: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") { i = skipLiteral(s, i); continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return s.length - 1;
}

/** Lowercase hex of a string's UTF-8 bytes: the one spelling both engines share (§5.3). */
export function hexUtf8(s: string): string {
  return Buffer.from(s, 'utf8').toString('hex');
}
