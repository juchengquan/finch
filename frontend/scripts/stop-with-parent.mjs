// Loaded into the backend by dev.ts, which holds the other end of its stdin: when that
// closes, because dev.ts asks for it or is gone in whatever way, the backend stops as on a
// signal. Left behind, it would hold the ledger and nobody would know.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM')).resume();
