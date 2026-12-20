# The native app has moved

The iOS, iPadOS, macOS, watchOS app, its Widget and Share extension, and the
`FinchCore` engine they share, now live in
**[juchengquan/finch-ios](https://github.com/juchengquan/finch-ios)**. The
design docs stayed here, in `plans/ios-macos/`.

This repository keeps what the two apps share: the web app in `frontend/`,
and the database format they both read and write in `contract/`. The native
repository receives `contract/`, the generated schema and the fixtures only
web code can make through:

```bash
bun contract/tools/sync-ios.ts <path to a finch-ios checkout>
```

Change the format here first; `finch-ios`'s `scripts/check-sync.py` fails on
any local edit there.
