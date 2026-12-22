// Remember the last call. Every row of a list derives the same lookups from the
// same store arrays; this computes each once per store change instead of once
// per row. The store replaces an array when it changes, so identity is enough.

export function memoLast<A extends readonly unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { args: A; result: R } | null = null;
  return (...args) => {
    if (last && last.args.length === args.length && last.args.every((a, i) => Object.is(a, args[i]))) return last.result;
    const result = fn(...args);
    last = { args, result };
    return result;
  };
}
