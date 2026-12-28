# UI layer architecture

> **Status:** post-refactor (2026-06-09). The `frontend/components/` directory is now layered: `ui/` → feature components → `app/`. 4-PR stack: #1 Icon shim, #2 store slices, #3 PageShell split, #4 primitive consolidation.

This is the contributor-facing reference for the post-refactor layout. The agent-facing orientation lives in `frontend/AGENTS.md`; this document is the deeper dive.

## Layers

### `frontend/components/ui/` — generic primitives

shadcn wrappers and our own primitives. All kebab-case. What a page is built from
(rows, cards, headers) is under "Rows, cards and headers" below.

#### shadcn wrappers over Base UI
`badge`, `button`, `checkbox`, `dialog`, `dropdown-menu`, `input`, `label`, `select`, `sonner`, `switch`.

Pages use the piece built for the job, not the parts:

| To | Use | Not |
|---|---|---|
| ask "Are you sure?" | `ConfirmDialog` (Base UI's AlertDialog: only its buttons and Escape answer it) | a `Dialog` with two buttons |
| pick one of a short list | `OptionSelect` | `Select` and its parts |
| pick from a list worth searching | `SearchPicker` (a `Drawer` on a phone, a dialog from tablet width up). The frame alone, for a picker that isn't a list, is `PickerFrame` | |
| pick a currency | `CurrencyPicker` in a form, `CurrencySelect` beside a setting (`components/form-pickers.tsx`) | an `OptionSelect`: there are 155 |
| pick a category's icon | `CategoryIconPicker` (`components/category-icon-picker.tsx`) | |
| label something | `Badge` | a `rounded-full` span |
| switch a filter or answer on and off | `ToggleChip` | a `button` with `aria-pressed` |
| tick rows | `CheckList`; one box: `Checkbox` | `<input type="checkbox">` |
| pick a palette colour | `ColorSwatches` | |
| edit, merge or delete a row or group | `RowActions` (asks before deleting) | a `DropdownMenu` and a `Dialog` |

#### Our primitives
| File | Symbol |
|---|---|
| `list-card.tsx` | `Card`, `ListCard`, `ListRow`, `ListLinkRow` |
| `group-card.tsx` | `GroupCard` |
| `money-row.tsx` | `MoneyRow`, `KindStripe` |
| `section-header.tsx` | `SectionHeader` |
| `screen-header.tsx` | `ScreenHeader` (also uses the ledger switcher and ⌘K button) |
| `header-button.tsx` | `HeaderButton` |
| `search-field.tsx` | `SearchField` |
| `page-header.tsx` | `PageHeader` |
| `pill-group.tsx` | `PillGroup` |
| `form-row.tsx` | `FormCard`, `FormRow` and the rows built on it (see "Forms") |
| `search-picker.tsx` | `SearchPicker` |
| `drawer.tsx` | `Drawer`: a phone's bottom sheet, swiped down to close |
| `confirm-dialog.tsx`, `option-select.tsx`, `check-list.tsx`, `toggle-chip.tsx`, `color-swatches.tsx` | as named |
| `amount.tsx` | `Amount` (see below) |
| `budget-bar.tsx` | `BudgetBar` (see "Budgets") |
| `refund-badge.tsx`, `apr-vs-may.tsx`, `skeleton.tsx` | as named |

##### Exception: `amount.tsx` is a formatting primitive

`Amount` gets its formatting context from `@/components/use-money`: the active
ledger, display currency, privacy flag and exchange rates. That hook does read
the rates slice from the store, so the exception is exactly one hop wide and
deliberately narrow — `Amount` itself reads no store, holds no business logic
and fetches nothing; it renders a figure with the classes and text that hook
returns. The sign and currency rules live in the React-free, tested
`lib/amount.ts`. Do not copy the hook import into other `ui/` primitives, and do
not widen it into a direct `lib/store` read.

Pure primitives — no business logic, no data fetching, no zustand reads. Composable.

### `frontend/components/<X>.tsx` — feature components

21 feature components in `components/` (43 total `.tsx` + `.ts` files; 22 are in `ui/`). Kebab-case by default. Examples:
- `PageShell.tsx`, `DesktopShell.tsx`, `MobileShell.tsx` (the shell; allow-listed names)
- `transaction-row.tsx` (the one transaction row) and `category-glyph.tsx` (its icon)
- `command-palette.tsx` (the ⌘K palette)
- `transaction-view.tsx` (a transaction, opened by `transaction-dialog.tsx`) and `add-expense-form.tsx` (adding one)
- `rule-builder-dialog.tsx` / `merchant-picker-dialog.tsx` / etc. (renamed from `*-sheet.tsx` per PR 3)

Each composes primitives from `components/ui/`, reads state from `lib/store/`, and renders. Pages are mostly `'use client'`.

### `frontend/components/icons.tsx` — typed lucide barrel

Sole entry point for lucide icons. ~50 re-exports (`ChevronUp as ChevU`, `ArrowDown as ArrowDl`, etc.). Consumers import from `@/components/icons`, not `lucide-react` directly. Typo'd icon names are tsc errors.

### `frontend/app/<page>.tsx` — the pages

The App Router. 19 routes in `(main)/`. Every page wraps in `<PageShell>`. Pages are mostly `'use client'`; the server-component placeholders `goals`, `reports`, `settings/account` and `settings/ledger` are deliberate redirects to `/budgets`, `/insights`, `/settings` and `/settings/ledgers` (not unfinished features).

## File conventions

- `components/ui/*` — kebab-case. PascalCase forbidden (CI check).
- `components/<X>.tsx` — kebab-case by default. PascalCase allowed only via the allow-list in `scripts/check-component-filenames.sh` (currently 4 entries: `PageShell.tsx`, `primitives.tsx`, `DesktopShell.tsx`, `MobileShell.tsx`).
- `components/icons.tsx` — single barrel, no other icon files.

## Layer rules (enforced by code review; the CI script enforces filenames only)

| From | To | Allowed? |
|---|---|---|
| `components/ui/*` | `components/ui/*` | ✓ |
| `components/ui/*` | `@/components/icons` | ✓ (typed lucide barrel is a one-off exception) |
| `components/ui/*` | `components/*` | ✗ (primitives don't reference features) — exception: `amount.tsx` → `use-money` (provider hook only, documented above) |
| `components/ui/*` | `lib/store/*` | ✗ (primitives don't read state) |
| `components/*` | `components/ui/*` | ✓ (composing primitives) |
| `components/*` | `components/*` | ✓ (sibling feature components) |
| `components/*` | `lib/store/*` | ✓ (reading state, calling actions) |
| `components/*` | `@/components/icons` | ✓ (typed lucide imports) |
| `app/*` | `components/*` | ✓ (pages compose features) |
| `app/*` | `components/ui/*` | ✓ (pages compose primitives) |
| `app/*` | `lib/store/*` | ✓ (pages read state, call actions) |
| pages, `components/*`, `lib/store/*` | `shared/*` | ✓ (the rules and types the server uses too) |
| pages, `components/*`, `lib/store/*` | the server | only `callApi` and what else `lib/api-client.ts` has (`lib/api-routes.test.ts`) |
| pages, `components/*`, `lib/store/*` | `backend/*` | ✗, types too (`lib/boundary.test.ts`; `bun run check:build` looks in the build) |

## Icon pattern (PR 1)

```tsx
// Import the typed lucide symbol from the barrel:
import { ChevU, Bell, Fork } from '@/components/icons';

// Use in JSX:
<ChevU size={16} />
```

The old `<Icon name="chev-u" />` shim is deleted. Prefer typed lucide imports from `@/components/icons` for all new code. Typo'd names like `<Wrn />` are tsc errors.

## Rows, cards and headers

Every page is built from these, so it looks like the others without deciding
anything. Don't write card classes, row borders or section labels by hand.

```tsx
<MobilePage header={<ScreenHeader title={t('title')} trailing={<HeaderButton aria-label="…" onClick={…}><Plus size={18} /></HeaderButton>} />}>
  <PageBody>
    <SectionHeader title="December 2026" figure="−$226.09" />
    <ListCard>
      {rows.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}
    </ListCard>

    <GroupCard title={group.name} figure={<Amount value={total} kind="inherit" />} action={<Menu />}>
      {accounts.map((a) => <ListLinkRow key={a.id} href={…} title={a.name} figure={<Amount value={…} />} />)}
    </GroupCard>
  </PageBody>
</MobilePage>
```

| Need | Use |
|---|---|
| A transaction, anywhere | `TransactionRow` (`components/transaction-row.tsx`). It takes only the `tx`: names, icon, tags, badges and links come from the store. `selection` turns it into a tick box, `balance` adds the balance under the amount, `trailing` puts controls beside it. `amountIn` picks the figure: what counts in totals (default), what was `typed` (rule previews), or what moved the `account`, in its currency (account pages). `legs` makes it stand for a whole transfer or a purchase paid from several accounts (see "Activity and Pending") |
| A transaction in a wide table | `TransactionTableRow`, with `TRANSACTION_TABLE_CELL` for the header cells; `actions` puts buttons in its status column. Only from 1024px: use the list below that |
| Money that isn't a transaction (scheduled, transfers, forecast) | `MoneyRow` with `CategoryGlyph` and `stripe`; `current` on the open one in a column list; `hoverActions` for quick icon buttons that a ⋯ menu in `trailing` offers too |
| Several facts on a row's second line | `RowDetails`: when they don't fit the note goes first; then a narrow row puts the date on a line of its own and a wide one shortens the name; date and account stay. `lines={2}` lets them continue below |
| A month with figures on its days | `MonthCalendar` (`components/month-calendar.tsx`): the pickers, Today, two totals and the grid, with a name for each day. It knows nothing of what the figures mean: `days`, `labels`, `about` and `note` say it, and the rows under it are the caller's. `currency` when they are in an account's own |
| Transactions as a calendar | `TransactionsCalendar`, `useCalendarView` and `ViewSwitch` (see "A calendar of transactions") |
| A month of transactions | `MonthHeader` over a `ListCard`, with the sections from `monthFeed` (`shared/select.ts`): the totals are the whole month's, even when the page ends inside it, and are in the currency the rows print. An account page totals `accountAmountOf` and passes `currency`; a list that mixes accounts totals the `ActivityRow`s of `lib/activity.ts`, in which the two sides of a transfer cancel, and passes no currency. `net` adds what is left of the two; `MonthFigures` is the totals alone, for a table |
| Any other row | `ListRow`; `ListLinkRow` when it opens a page (`badge` after the name, `current` on the open one in a column list, `children` for a row of another shape, `trailing` for the row's own controls, `onPress` when it opens a dialog); `SettingsRow` in `SettingsSection` for settings |
| A card of rows | `ListCard`, or `GroupCard` when the group folds (`useClosedGroups('budgets', ledgerId)` remembers the closed ones per ledger, on the device) |
| A card of anything else | `Card` |
| Another card or row shell | `CARD_CLASS` (`lib/shape.ts`) and the `list-rows` utility, which draws the dividers between direct children |

- **Amounts:** in a row the figure is plain and the stripe carries the type
  (`amountKindFor` → `STRIPE_CLASS`); only totals pass a `kind` to `Amount`.
- **Coloured text:** write `text-success`, `text-warning` and so on. They resolve
  to a shade that reads on every surface (`--*-ink` in `globals.css`), while
  `bg-*` keeps the accent. `lib/theme-contrast.test.ts` checks both themes.
- **Words on a row** are pure rules in `lib/transaction-row.ts`.

## Forms

Every form looks and closes the same: ✕ and ✓ in a bar that stays in view, cards of
icon rows under it, a small label on each row. The parts:

```tsx
const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: close });

<FormSheet open={open} onLeave={leave} title={t('title')}>
  {open && <BudgetForm leave={leave} onDone={close} onWork={onWork} />}
  {prompt}
</FormSheet>

function BudgetForm({ leave, onDone, onWork }) {
  useFormWork(onWork, dirty, saving);            // what leaving would interrupt
  const save = useOnce(async () => { …; onDone(); });  // never twice at a time
  return (
    <>
      <FormBar title={t('title')} onClose={leave} onSave={save} saving={saving} />
      <div className={FORM_BODY} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          <FormNumberRow icon={Banknote} tone="amount" label={t('limit')} value={…} read={cleanAmount} onValue={…} data-autofocus />
          <AccountRow ledgerId={activeId} value={…} onChange={…} />
        </FormCard>
      </div>
    </>
  );
}
```

| Need | Use |
|---|---|
| The frame | `FormSheet`: a phone's whole screen; from tablet width up a dialog in the middle (`size="fit"` for a few fixed rows), or `variant="panel"` |
| A text or date field | `FormTextRow`; `error` puts the message under it |
| An amount, a rate or another number | `FormNumberRow`; `FormNumberInput` in a row of your own, `NumberInput` outside a form sheet. They take a decimal comma: `read` says what the text means (`cleanAmount`, `cleanBalance`, `cleanDecimal` in `lib/number-text.ts`), the form gets it with a point, and the field shows what was typed. Not `type="number"`: Chrome drops the comma. Whole numbers (a day, a priority) can use it |
| A date that may be left out | `FormDateRow`: it has a clear button, and `time` adds a time of day once there is a date |
| A field that opens a picker | `AccountRow`, `CategoryRow`, `MerchantRow`, `TagRow` (`components/form-pickers.tsx`), or your own `FormPickRow` with a `SearchPicker` |
| A switch or a segmented control | `FormControlRow`; `note` says what the switch does now, or why it can't be used |
| The currency an amount is typed in | `CurrencyPicker inline`, as the amount row's `trailing`, with `ChargeNote` under it: what the account is charged, or which rate is missing (`accountCharge`). Not on a transfer: each side is in its account's currency |
| A split over categories | `SplitEditor`, in the transaction view and in the add form; `splitEditorState` says whether it can be saved |
| Posted or pending | `StatusRow` (`components/status-row.tsx`) |
| A value that can't be changed | `FormRow` |
| Something to do (split, delete) | `FormActionRow` |
| What went wrong with a save | `FormAlert`, with `useErrorText` for the reason |

- **Nothing is written before ✓**, by the pickers neither: a new merchant or tag is
  part of what the form saves.
- **`leave` is the one way out**: ✕, Escape, the dimmed page, Back and closing the tab
  all go through it, and it asks when there is something to lose. Report `dirty` as
  "differs from what it started with", not "was touched". After a save call the
  form's `onDone`, not `leave`.
- **Back** takes one step: while a form is open there is an extra history entry
  (`lib/back-guard.ts`). To go to another page from an open form, close it with
  `leave({ then: () => router.push(…) })`; pushing straight away would race with
  taking that entry off. An open picker (`PickerFrame`) has an entry of its own: Back
  closes it before the form is asked about.
- **A save** waits for the server and keeps the form open when it fails. Use a store
  action built on `trySync`, which makes no toast and reads the ledger again after a
  failure. Give an add an id of its own (`useState(() => newId('e'))`): sent again it
  finishes the first try instead of booking a second one.
- **A plain `Dialog` that saves** and stays open for the answer passes `busy` while it waits:
  then nothing dismisses it - the browser's Back button included (`useHoldBack`) - so a refusal
  finds the form with what was typed. `FormSheet` has the same from `useLeaveGuard`. To go to
  another page once such a save is done, wait for `backIsFree()`, or use `useGoOn`: pushing
  straight away races with taking the history entry off, as above. `lib/busy-dialog-dom.test.tsx` lists them all: add a new one there.
- **finch was updated** while the page stayed open: the save is refused, and the notice along the
  top says so, once for all of them (`components/update-notice.tsx`). A form adds nothing:
  `useErrorText` gives null for it, and `failureToast` stays silent. What was typed stays.
- **No answer** (`result.unknown`) means it may be saved. Say that, not "not saved";
  pass `unsure` to `useFormWork`; and until an answer comes, keep the fields locked and
  send exactly the same again, as `add-expense-form.tsx` does.
- **The server can't be reached**: a quiet bar along the top says so and goes away by itself
  (`lib/reach.ts`, `components/reach-notice.tsx`). Reads are tried again with growing pauses,
  and one is dropped once nothing has arrived for 15 s, also halfway (a file download isn't);
  a save is never sent twice by itself, nor cut short: its dialog stays held until the answer,
  and after 8 s a read beside it finds out whether the bar has to say something. Only an
  answer with the `x-finch-api` header is finch's: any other (Tailscale Serve's 502, a 404 of
  the web app) counts as none. In a test `dom.serve` adds it; a `ForeignAnswer`
  (`lib/answer.fixtures.ts`) goes without.
- **finch answers but can't open the ledger** (a 5xx, before a first ledger): after the second
  such read in a row the same bar says that, never both (`ReachNotice`, `faults` in
  `lib/reach.ts`). A ledger it refuses has the notice of `StoreHydration`; while that is up the
  page looks again every 30 s when it is in front, and not beside a change on its way or a
  file that is being made (`workOnItsWay`). All the reads of the ledger are one chain: a new reason to ask
  again uses `nextRead` there.
- **Until a ledger has arrived** the store holds the demo seed. A page draws a skeleton while
  `useHydrated()` is false, however long that is (so does the ledger switcher), shows nothing
  of the store, and disables every way to add, change or delete. A ledger begun from the
  sample has the same ids, so an item is looked up by its id only then (`useTransaction`,
  `useFollowLedger` and the detail pages see to it). What is about the ledger's file (Backups,
  Import & export) stays in use.
  `lib/no-ledger-dom.test.tsx` opens every page that way, a new one too; the page of one thing
  needs an id there that the sample has.
- **Which state is the later one is the server's to say** (`shared/state-stamp.ts`): every state
  it sends carries a number, taken one at a time with the ledger's changes, and a state older
  than the one on screen is dropped, whatever order answers arrive in. Put every state in the
  store with `applyServerState` (`lib/store/hydrate.ts`), never `setState` of ledger rows.
- **A change that is gone from the screen with its save unanswered is said**, once the save has
  waited 2 s: "That change may have been saved" (`useChangeMissing` in `lib/store/hydrate.ts`,
  shown by `StoreHydration`). Every state lists the saves it includes (`shared/saves.ts`), so a
  change that is there, only its answer late, isn't. A dialog or form that stays open for its own save
  sends it with `ownSave(() => updateTag(…))`, or with `trySync`: it tells the person itself. A
  save sent any other way is spoken of.
- **Adding a transaction from somewhere**: `openAddExpense({ type, accountId, categoryId })`
  (`components/add-expense-dialog.tsx`); `AddStart` (`lib/add-start.ts`) lists all it can
  start with. What it starts with is not an unsaved change. The + in the shell and in ⌘K
  use `useAddFromHere`, which starts on the account whose page is open. Nothing else is
  guessed: no category until one is picked.
- **Filled in from something that exists**, the form takes that one's accounts or asks for
  them, never the first of the list. `duplicateStart` copies a transaction: dated now, and
  without its note, receipts and scheduled item. `scheduledStart` is one date of a
  scheduled item (see "Scheduled").
- **The currency** of an amount is the account's until one is picked; from then on another
  account doesn't change it. The figure stays as typed either way.
- **An add is one write**, its split included (`splits` of `addTransaction`). A retry is
  compared with what was booked, split and scheduled date too (`_shared/caller-id.ts`).
- Focus goes to the form itself, so a phone's keyboard stays down; mark a field
  `data-autofocus` where the form is for typing it.

### The transaction view

`openTransaction(id)` (`useTransactionDialog`) opens any transaction, from anywhere, by
its row's id or its entry's. There is one view for every kind and no separate editing;
`/tx/<id>` and `/transfers/<id>` show the same view as a page.

- **Where it stands:** from 768px up it is a panel, 432px wide, at the right edge and
  as tall as the window. It lies **over** the page and never moves it: no column
  changes width, no list scrolls. Beside an account's detail column at 1280px it covers
  the right two thirds of that column, which leaves the names in view and the amounts
  not; the accounts list stays whole. A panel that took its room from the page
  would leave the frame less than its 920px and make the list disappear under the
  pointer. On a phone the view fills the screen.
- **The page beside it stays in use.** Pressing another row shows that one instead;
  any other press does what it always does and closes the panel. With unsaved changes
  the press is held back until the person has answered, then carried out
  (`components/use-page-presses.ts`). The open transaction's row is marked
  (`useOpenEntry`; `TransactionRow` does it by itself). Only the page counts, the element with
  `data-slot="page-shell"`. Code that navigates by itself wraps it in
  `leaveTransaction(() => router.push(…))`, as ⌘K does; that also asks for a
  transaction that is the page itself.
- **The draft** (`lib/transaction-edit.ts`) holds only what was edited. Everything else
  is read from the store, so a change made in another tab shows up by itself. When the
  same field changed on both sides the view asks which one stays.
- **Duplicate** opens the add form as a copy of what is saved, after asking about unsaved
  changes. It isn't offered where the form can't say the same: a purchase paid from several
  accounts, and half of a transfer whose other half is gone. An adjustment is copied as a
  balance to reach (`AdjustBalanceForm`).
- **Saving** is one server action, `editTransaction`: all of it or nothing. It sends
  only changed fields, and with them the values they were changed from (`expect`); the
  server refuses the save when one of those is different by now. Receipts follow, one
  upload each, under an id of its own; the ones that fail stay in the view and ✓ tries
  just those again.
- **Deleting** asks, closes the view, and offers Undo once the server has done it (next).

### Undo after deleting transactions

Every place that deletes transactions tells it with `useUndoToast()`
(`components/use-undo-toast.ts`): the view, the selection bar, voiding, the Transfers page.

```tsx
const result = await deleteTransactions(ids);
if (result.ok) undoToast({ message: t('deleted'), count: ids.length, undo: result.undo });
```

- Say it after the answer, which carries the token. Without one there is no button.
- Several transactions go in one action, never one after another: only the last delete can be
  undone.
- Undo is there for 8 seconds, for 20 when the delete was pressed without a pointer, and longer
  under the pointer, up to a minute. ⌥T moves the focus to the toasts, Tab to the button.
- Any other change in the tab takes it away (`lib/store/undo-offer.ts`). A change from another
  tab doesn't: pressing Undo then says that it is too late. The server decides
  (`backend/db-architecture.md`, "Undo after a delete").
- For a moment after it goes, a tap on its place does nothing: the hand was on its way to Undo.
- Only transactions: nothing else that is deleted can be undone.

## Columns: a list and what is opened from it

`ColumnFrame` (`components/column-frame.tsx`) shows a list and the open item side by
side where there is room, and one at a time where there isn't. Accounts, Budgets and
Scheduled use it. Three files make a section:

```tsx
// budgets/layout.tsx: the list lives here, so opening another item never redraws it
const openId = useParams<{ id?: string }>().id ?? null;
<ColumnFrame listLabel={t('allBudgets')} list={<BudgetsList selectedId={openId} />} openId={openId}>
  {children}
</ColumnFrame>

// budgets/page.tsx: what stands beside the list while nothing is open
<ColumnPlaceholder icon={Target} title={t('selectBudget')} />

// budgets/[id]/page.tsx: the item
<MobilePage header={<DetailHeader title={name} caption={left} backHref="/budgets" actions={menu} />}>
  <PageBody className={cn(DETAIL_WIDTH, 'pt-4')}>…</PageBody>
</MobilePage>
```

- **What you pass:** `list`, `listLabel` (for screen readers), `openId` (from the
  address, or null) and the children. There is no mode, callback or width to pass.
- **What it does:** keeps the list mounted with its scroll position, folded groups
  and focus; starts each item at its top; brings the open row into view when another
  item opens and when the list appears, if it isn't in view already; and moves the
  focus when opening or closing takes it away (to the item's heading, back to its
  row, or to the list when the row's group is closed). For that, the list marks its
  open row (`ListLinkRow current`), and the item has a `DetailHeader`.
- **The limit** is 920px of room for the frame (a window of about 1140px, or 980px
  with the sidebar collapsed), measured by CSS alone. Both columns are always
  mounted, so resizing across it keeps an open form or a reconcile session. Below
  it, `/accounts` is the list and `/accounts/<id>` the account.
- **The `columns:` variant** styles anything inside the frame for the side-by-side
  layout (`columns:hidden`). It never applies outside a frame. Don't ask the
  viewport in JS.
- **The empty column** can hold anything, not only a placeholder, with two limits:
  - `page.tsx` unmounts when an item opens. A page whose empty column has state
    (Scheduled's calendar: the month, the picked day) keeps that state in
    `layout.tsx`, or closing an item starts it over.
  - `page.tsx` is seen only beside the list, never on a phone. A view a phone has
    instead of the list (Scheduled's Calendar/List switch) goes in the `list` slot.
    Hide the one not in view with CSS (`columns:hidden`, `columns:flex hidden`): the
    frame gives the focus back to the row that was pressed, or the first one shown.
- **Ledgers:** `const ready = useFollowLedger(item, '/budgets')` in the item's page. A
  link into another ledger shows that ledger in this tab only; when the user picks
  another ledger, the item closes. Draw a skeleton until `ready`. Only what the user
  picks goes through `setActiveId`.
- **What must outlive a click on another row** (a half-filled form in the page) is
  kept per item for the tab, as `useReconcileSession` does with `useStored`. Keep
  only what the user typed: a figure the app filled in is worked out again on
  return. End it when the item is archived or gone, and when a restore, import or
  reset replaces the ledger (`lib/reconcile-session.ts` does all three).
- **Scrolling:** each column scrolls by itself and clears the phone's tab bar; the
  shell's own scroll area has nothing to scroll. A page-level `scrollIntoView` or
  `sticky` works inside its column.
- `DetailHeader` replaces `ScreenHeader` on such an item: one sticky bar for every
  width, with back on a phone and close beside the list.

## Budgets

The list, the summary card and the budget page say the same things with the same
figures. Don't work any of them out in a component.

- **Figures:** `budgetFigures` (`lib/budgets/summary.ts`) gives each budget with what
  its row prints; `sharedLimit` (a group's total, or null when its budgets don't add
  up) and `summarizeBudgets` (the card) take those, so they can't disagree. Both count
  only budgets running today. The rules are on `summarizeBudgets`; whatever is left
  out, the card and the group say. An ended budget is worked out for its last day
  (`budgetDay`).
- **Days left** is `budgetDaysLeft`: today counts, as on iOS, and a turnover time ends
  it. A forecast's `daysRemaining` is another figure, without today.
- **Words:** `useBudgetWords()` for what is left or over, the period and the time left.
- **The form** sends only what was changed (`budgetEditPatch`), so a value it doesn't show
  is never lost. A new "Carry over at most" (`rolloverLimit`) recalculates nothing: closed
  periods keep what they carried, and the one in progress is the first it applies to
  (`editBudgetWithRollover`). A goal's target date (`endDate`) is the last day that counts;
  its time (`endTime`) is only shown, in both apps. A spending budget shows an end date
  only when it came with one.
- **The bar** is `BudgetBar`, and `BudgetHistoryChart` for past periods. Over a budget,
  both show the limit as a line and stripe what is past it: never cut off at 100%, and
  never told by colour alone.

## Scheduled

The list, the calendar, the item's page and the ⋯ menus say the same dates. Don't work
any of them out in a component.

- **Dates:** `scheduledItem` (`lib/scheduled.ts`) says when an item is next due,
  whether that is overdue, or why it has ended; `monthOccurrences` gives the dates of a
  month with the state of each. Both follow Post and the generator: skips, posted dates
  and a plan's last payment count. A past date neither posted nor skipped is overdue,
  unless it is before `missedFloor`: the last date settled, or for an auto-post item the
  day finch began to cover it. Then it is `lapsed`: shown, still to be posted from its
  day, but owed by nobody and not counted. No load books it: the generator starts after
  the day it last ran (`backend/db/domain/scheduled/auto-post-mark.ts`), so it also runs
  after a save that needs it (`needsRunAfter`). A date it had no exchange rate for is in
  the item's `refused`, and named above the list and on the item's page until it is
  posted or skipped. `scheduledGroups` makes the list.
- **The calendar** is `MonthCalendar` with the scheduled dates in it and under it.
- **Money:** `monthCash` gives each day's and the month's in and out: what is
  *scheduled*, posted or not, in the ledger's base at each date's own rate. Transfers,
  skipped dates and amounts that vary are in neither; an item without a rate is named.
  What one date books is `bookedShares` (`shared/scheduled-shares.ts`), which the server
  posts from too: income split 60/30 books 90% of its amount.
- **State and actions** are in `ScheduledProvider`, in the section's layout: the
  calendar's month and day, and `post`, `change`, `skip`, `unskip` and `remove`. Every
  action takes the date shown beside its button, asks before posting one still to come, and
  ignores a second press for a moment, because the row has moved to its next date by then.
  Use `DateActions` and `ScheduledMenu` rather than calling them from a new button.
- **Posting with changes**: `change` opens the add form filled in for the date, and so does
  `post` when the item has no amount. What it saves is linked to the item and to the *due*
  date (`sourceTemplateId`, `occurrenceDate`), whatever date the entry gets, so counts, plan
  and overdue marks move as with Post. `expectOpen` has the server refuse a date that was
  posted or skipped meanwhile, by the same check as Post
  (`backend/db/domain/_shared/open-occurrence.ts`). Income split over several accounts can only
  be posted as it is: the add form books to one account (`postsFromForm`).
- **Auto-post** is on for a new item, as on iOS, so saving one due today books it at once.
  It can do nothing for an amount that varies or for split income: the form shows the
  switch off with the reason (`AutoPostNote`) and saves it off. A transfer has it like any
  other item; between two currencies what arrives is worked out at the rate of the date.
- **An item's end** (`endDate`) is a day: both engines drop a time stored with it.
- **Detected charges** end the list (`DetectedCharges`): merchants that charge at a steady
  pace and have no item, from `detectRecurring` (`lib/detect-recurring.ts`), a port of the
  native selector: change both or neither. A press opens the form filled in
  (`openFromCharge`). They can be folded, not dismissed.
- **Words** (days, months, frequencies, "next …"): `useScheduledWords()`.

## Activity and Pending

Both pages list, count, select and confirm **transactions**; the store has a row per
account a transaction touches. Don't count the store's rows.

- **`activityRows`** (`lib/activity.ts`) makes the rows: one for a transfer, one for a
  purchase however many accounts or cards paid for it. `row.tx` is what is drawn, with the
  whole amount; `row.legs` are the store's rows; `actionIds(row)` is what to name when acting
  on all of it.
- **`filterActivity`** then **`activityFeed`** give the page: `due`, `upcoming` and the
  months. The rows are filtered as drawn. "Money in" or "Money out" leaves one side of a
  transfer, and an account leaves only its own part of a row: its side of a transfer, its
  payment of a purchase. That part then counts in the totals, as on iOS. A category
  takes the ones under it along, and matches any part of a split; the row keeps the
  whole amount.
- **The narrow list folds `upcoming`** into one line. Not while searching, filtering or
  picking, nor when it is all there is: no action may take a row that is folded away. A new
  one for many rows at once has to switch the fold off too.
- **A new filter** goes in `ActivityFilter` and `filterActivity`, `filterCount`, `draftOf`
  (`components/activity-filter.tsx`), `parseOne` (`lib/use-saved-searches.ts`, which must
  still read what was saved before it) and, when it names something that can be deleted,
  `readDraft`, which leaves out what is gone. Sections, totals, "Mark all reviewed" and
  "Select all" follow by themselves.
- **Order and months** are options of `activityFeed`, picked in the ⋯ menu. Pending rows
  stay newest first. Without months there is `list` in place of `sections`, and no totals.
  Only the grouping is remembered, on the device.
- **Amount limits carry their currency** (`amountCurrency`): they are typed in the display
  currency and keep it, also in a saved search. null is the ledger's base, which is what a
  search saved before there was a currency means. A row is compared as it is printed.
- **What acts on many rows acts on what the filter shows**, never on more: "Mark all
  reviewed" names its entries, and a picked row that a filter hides is not counted.
- **Picked rows** go through `useBulkActions` (`components/bulk-actions.tsx`): confirm,
  recategorize, delete. Each is one server action, so all of it happens or nothing, and
  each reports how many it changed. Recategorizing sends only `recategorizableIds` and
  says why the rest stayed. Deleting a part takes the whole transfer or purchase, and a
  half of a transfer between ledgers takes the other; the question says so
  (`shownInPart`).
- **Confirming and voiding**, also on an account's page, go through `usePendingActions`,
  once per page, with
  `PendingButtons`; draw its `prompt`, which asks before voiding. Give the page the rows of
  `shown(transactions)`: a purchase of several entries stays off it until every one is
  written, so nobody sees or confirms half of it. Voiding is one write for all of them, so one
  Undo brings them back together. A double press never reaches the row
  that moved up. The focus goes to the same button of the next row, within the section
  (`data-pending-section`), or else to the page (`data-pending-home`): a second Enter must
  never do something else. "Confirmed" and "Voided" are said when the server did it.
- **A merchant** is matched on the Pending page only, and only for purchases, income and
  refunds. "Confirm due" uses one the user picked or typed, not a suggestion. A transfer
  is confirmed as it is. Half of a transfer between ledgers says that the other ledger
  changes too (`useOtherLedgerNote`).

## A calendar of transactions

Activity and an account's page have a List | Calendar switch. The calendar is made from
the rows the list would show, so it follows the search and every filter by itself.

- **`transactionMonth`** (`lib/month-cash.ts`) gives the days and the month's totals from
  those rows and the function the list totals them by. A day counts as on iOS: by
  direction, so a refund is money in, and with pending rows. The month's two totals are the
  list's month header, which counts posted rows only. The line under them says so, and how
  many pending rows the days count besides.
- **The rows** are those of `rowsAt`: the picked day's, or the whole month's. Pending rows
  are among them, with their buttons. Select and Sort act on these rows. "Mark all
  reviewed" and "Group by month" are for the list only, and so is reconciling.
- **`useCalendarView`** belongs in the page itself, so the month and the day outlive opening
  a transaction. The device doesn't remember any of it, as on iOS.

## Accounts

- **The form** sends only what differs from what it started with, null for what was
  cleared. A card's days and limit are sent only while the type is a card, and are kept
  when it changes. Icon and colour aren't in it, so what iOS stored stays.
- **A card's next payment and what is left of its limit** come from `lib/credit-card.ts`.
  A day past the end of a month is its last day.
- **Net worth** counts open accounts with `includeInNetWorth`; use `netWorthTotals` and
  its neighbours in `shared/select.ts`, never a sum of your own. A group's subtotal counts
  all of the group.
- **Delete** is offered only when `accountUnused` (`shared/account-unused.ts`); otherwise
  archive. An opening balance goes with the account. The server refuses an account with
  transactions, holdings or scheduled items by itself. Something new that names accounts
  must be added to `accountUnused`.
- **The order** is a `sort_order` column, unlike the budgets': `AccountsReorder` keeps the
  moves to itself and writes once, when it goes away, only the rows whose place changed
  (`accountOrderChanges`, `shared/order.ts`).

## Settings and its lists

- **`components/settings-pages.ts` lists every page of Settings.** The list on
  `/settings`, ⌘K and the desktop breadcrumb read it: add a page there, its name as
  `nav.<id>`, and it is in all three.
- **`ListPage`** (`components/list-page.tsx`) is a page inside Settings that is a list:
  title, `search`, `add` (the +) and `menu` (the ⋯, for everything else, by name). It
  puts them at the top right on a phone and beside the search box on a wide screen.
- **What a category, tag or merchant holds** comes from `lib/filed.ts`: `filedCounts` for
  the figure on its row, `filedTransactions` for the page the row opens
  (`components/filed-page.tsx`). They share one rule, so the two always agree. Both are
  about the active ledger; a row is a whole purchase, and under a category it shows that
  category's part of it.
- **A page of one thing** outside a `ColumnFrame` has a `ScreenHeader` with `back`; the
  breadcrumb leads back on desktop (its name: `itemName` in `DesktopShell.tsx`).
  `useItemGone` closes it when the thing is deleted. `useOpenedFrom` there and
  `useReturnToRow` in its list put you back on the row you came from.
- **Another ledger's figures:** `useLedgerFigures` and `useMoney().convert`, printed with
  `Amount currency=…`. `Amount` without a currency is always about the active ledger.
- **Currencies:** every one finch offers is in `ALL_CURRENCY_CODES` (`shared/currencies.ts`,
  the same list as FinchCore's); a ledger file can hold others. Print amounts through
  `lib/data.ts`, never from a table of symbols. Which ones are switched on, and switching
  one on, is `useTrackedCurrencies`: while nobody has chosen it is those in use, and
  writing a list worked out any other way switches currencies off on iOS.
- **Automatic rates:** the server fetches them (`backend/rates/`, `README.md`). `RatesOnOpen`
  asks it when finch is opened; `useRateUpdates` has the switch, the last update, what
  is held back and "Refresh now". Not in the finance store: none of it is in the ledger.
- **A category's icon and colour** are null when it has none of its own.
  `effectiveCategory` (`lib/category-style.ts`) gives what to draw; never save that.
- **Replacing the ledger file** (restore, import) goes through `useReplaceLedger`, which
  asks a second time when changes would be lost. While finch can't open the ledger only
  `LEDGER_FILE_PAGES` can be used, below a banner.
- **Rules** store ids; `describeCondition` and `describeAction` with `useDescribeDict()`
  say names, and "(deleted category)" for what is gone. Never print a rule's JSON.

## Charts

All in `components/primitives.tsx`. They read the theme's colours and take amounts in
the ledger's base currency.

| Need | Use |
|---|---|
| Money per month | `MoneyChart`: `kind="bars"` (side by side), `"stacked"` (up and down from zero) or `"line"`. It draws the value axis, names one point's figures over the plot, and carries the keyboard, the screen-reader table and privacy mode |
| Amounts to compare in a list | `BarList`: name, note, figure, bar |
| A share or a rate | `Ring` |
| Spending per day | `CalendarHeatmap`, read like a `MoneyChart` |
| A trend beside its figure | `Sparkline`, decorative: say the figure in text |
| One amount shared out | `Sankey`, decorative: list the amounts under it |

- **Don't stretch text.** A chart is HTML in percentages, with SVG only for lines, so it
  keeps its shape at any width.
- **The axis** comes from `lib/chart-scale.ts`: round steps the currency can hold, always
  with zero, one unit for the whole axis. Convert with `useMoney().toDisplay` before scaling.
- **Colours:** income `--success`, spending `--negative` beside income and `--primary` on
  its own. Never tell two things apart by colour alone.
- **Month and range names** come from `lib/month-label.ts`, never from an English list.

## Insights cards

`lib/insights-layout.ts` lists the cards and what they start as; what the user changes is
kept on the device (`useInsightsLayout`). To add a card, add its id there, its component
to `INSIGHTS_CARD` (`components/insights-cards.tsx`) and its name to `insights.cards`. A
saved layout shows the new card last, without a reset.

- A card is an `InsightsPanel` whose `period` says the time it covers: `usePeriod(months)`
  for the page's own, otherwise its month, week or day.
- It is never blank or missing: with nothing to count it says so (`NothingToShow`).
- It starts over when it changes columns or while Breakdown is open. What the user set in
  it is held by the page (`cuts` for What if…).
- Two cards that show one thing use one selector. A month's spending is `monthlySpending`;
  by category it is `spendingByCategory`, whose rows add up to it.
- `SortableList` (`components/sortable-list.tsx`) is a list put in order by dragging, with
  a finger too, or with buttons. It isn't about Insights; use it wherever rows are ordered.

## PageShell pattern

One tree for both layouts; CSS decides which chrome shows, so a page keeps its
state across the 768px breakpoint.

- `app/(main)/layout.tsx` passes the tabs from `components/nav-tabs.ts`: the
  sidebar's two groups, and the phone's five fixed tabs. A page that is not a
  phone tab needs a link from one that is (`lib/shell-nav-dom.test.tsx`) and an
  entry in `PHONE_PARENT`, which keeps the right tab lit.
- The shell keeps a page's end clear of the tab bar and the floating +; pages add
  no bottom padding for it. A page's own bottom bar sets `data-covers-fab`.
- A collapsed sidebar is an attribute on `<html>`, set before the first paint
  (`lib/sidebar-state.ts`). Style it with the `sidebar-collapsed:` variant, not
  from React state, or it flashes open on load.
- Heights shared with the toaster are in `components/shell-metrics.ts`.

## Worked example: adding a new `components/ui/` primitive

Scenario: add a `<ColorDot />` primitive (a small colored circle for category colors) to `components/ui/`.

1. **Create the file** at `frontend/components/ui/color-dot.tsx`:
   ```tsx
   'use client';
   export function ColorDot({ color, size = 8 }: { color: string; size?: number }) {
     return <span className="inline-block rounded-full" style={{ background: color, width: size, height: size }} />;
   }
   ```

2. **Use it** from a feature component (e.g. `components/category-row.tsx`):
   ```tsx
   import { ColorDot } from '@/components/ui/color-dot';
   ...
   <ColorDot color={category.color ?? '#999'} />
   ```

3. **The CI script** (`bun run check:naming`) accepts the new kebab-case file. No further action needed.

## Test counts (post-PR 4)

- Total: 534 pass / 0 fail (matches the PR 3 baseline; PR 4 is pure refactor + docs).
- The 40 `useFinanceStore` consumers (verified post-#135) still work (PR 2 preserved the import path).
- The 388 `<Icon name="...">` call sites across 52 files are gone (PR 1; each was replaced with a typed lucide import from `@/components/icons`).
- The 5 `*-sheet.tsx` files are renamed (PR 3).
- The 12 promoted primitives are in `components/ui/` (PR 4).
- The 4-file allow-list passes `bun run check:naming`.
