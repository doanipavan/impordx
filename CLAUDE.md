# RDX Supplier Hub

B2B hub where **Redantex** (jewellery packaging, São Paulo) runs quotes, samples
and orders with **DEQI**, its supplier in China. Three kanban boards, one card
per piece, moving Quotes → Samples → Orders.

React + Vite + TypeScript · Supabase (Postgres, auth, storage, realtime) ·
Netlify · Tailwind.

## Traps that have actually bitten

**The database is the source of truth, not `supabase/migrations/`.** Tables and
policies were created by hand in the dashboard and never written down. This has
caused three production bugs: `card_items` had no `file_url`, `cards` had no
`logo_*_outside/inside`, and `unit_price_usd` was `numeric(10,2)`, silently
rounding away the third decimal DEQI quotes in. **Probe the real schema before
diagnosing anything** — never trust the TypeScript interfaces as evidence a
column exists.

```
node ~/.rdx-dbtool/db.mjs "select column_name, data_type, numeric_scale
  from information_schema.columns where table_name = 'card_items'"
```

**Two components reading one realtime channel takes the page white.** Every
hook names its channel from data (`cards:${board}`), so two mounted consumers
of the same hook collide and one unmount kills the other's channel. It has
happened twice — `4042d96` (notifications) and `3fe9a02` (the Orders timeline
above the board). Guard: `supabase.getChannels().some(c => c.topic === 'realtime:' + name)`
and return early. Applied in `useCards`, `useComments`, `useNotifications`.

**Excel dates come back a millisecond early.** `xlsx` round-trips a cell typed
as 09/09/2026 into `08/09/2026 23:59:59.999`, so reading the calendar fields
straight off it loses a day on every import. `calendarDay` in
`src/lib/cardSheet.ts` snaps to the nearest local midnight. The import parser
has no test runner but does have tests — run
`node_modules/.bin/jiti scripts/check-import-parser.ts`, and run it under
`TZ=Asia/Shanghai` too, because that is where the supplier is.

**`npm run build` is the authoritative typecheck.** `tsc --noEmit -p
tsconfig.app.json` reports ~71 errors that the real build does not — do not
quote that number as if it meant something.

**Errors are swallowed in many `catch` blocks.** Several were fixed to surface
the real message; more remain. When something "just fails", the cause is
usually being discarded rather than absent.

## Conventions

**The interface is English, all of it.** Doani writes in Portuguese and the
supplier reads English, so Portuguese has slipped into the UI twice — labels
once, and a `pt-BR` date format once. Includes anything `Intl` produces:
locale-aware dates and month names are interface text too.

**Status colour is semantic, not per-status.** Three families only — neutral
(waiting/closed), amber (running), green (done) — reused across all boards, so
one colour always means one thing. `STATUS_COLORS` in `src/types/index.ts`.

**Timestamps are pinned to São Paulo and labelled BRT.** Redantex and DEQI are
ten hours apart; the same event must not read as two different times.
`formatDateTime` in `src/lib/utils.ts`. **`formatDate` is deliberately not
pinned** — deadlines are typed as plain dates and stored at UTC midnight, so
pinning them would shift every deadline a day for the supplier.

**Delivery runs on two rulers, and both live in `orderSchedule`.** The
**plan** is 120 days from the day the sample was approved — `sample_approved_at`,
stamped by `stamp_sample_approved` when a card on the samples board reaches
`Approved`, carried through promotion because promotion moves the same row.
`order_confirmed_at` (stamped at Placed by the safety net — the "PI Approved"
branch has never once fired) is the fallback for a confirmed quote that never
was a sample, and `kind` reports which was used so the fallback is never silent.
The 120 splits into two `ORDER_LEG_DAYS` legs: 60 for the supplier to have it
ready, 60 to land it in Brazil.

A third ruler sits above both since migration 070: the forwarder's **ETA**.
`card_shipping` holds `etd`/`eta` as plain dates, and when an ETA exists it is
the arrival — `arrivalKind` says `eta`. It is the only one of the three that is
a measurement; the other two are arithmetic, and those 50 days are 50 of the
120 the client is told about. The table is **not** columns on `cards` on
purpose: the supplier reads its own card row in full, every column, so an `eta`
column would hand them the leg to Brazil that the board, the card and `Arrived`
all withhold. `card_shipping` is Redantex-only at the database, so the ETA is
simply absent on a supplier login and no screen has to remember to hide it.
Moving a card to `Shipped` opens the prompt for the dates; it never blocks the
move, and the timeline counts what shipped without an ETA instead. The client
still hears a ten-day band, not an exact day — the ETA makes the band right,
it does not turn it into a promise. Test: `scripts/check-shipping-dates.ts`,
which proves the isolation with both supplier logins in a rolled-back
transaction.

The **forecast** takes over the moment the supplier names a ready date
(`delivery_date`): the goods land `LOGISTICS_TARGET_DAYS` = 50 days after that
date — Redantex's own logistics meta, set 14 Sep 2026. The plan's day 60 is
kept alongside (`plannedReady`) so the supplier's date can still be judged
against it; otherwise a supplier who slips moves the ruler with them and is
never late. Doani chose the full 120 as the fallback, not 60 + 50: until the
supplier speaks, the promise made to the client stands. `Arrived` (migration
042) stamps `arrived_at`; `logisticsOutcome` scores the leg against the 50.
The supplier never sees `Arrived` — the day the goods landed would reveal the
transit time the shipping leg withholds.

Nothing about either rule is stored — not the delivery date, not the lead time
in SQL. The plan has already changed three times in one day (130 batched → 120
batched → 120 flat), and a stored value would have kept answering with the dead
rule on every existing card. Every view — Gantt, arrivals panel, card panel —
reads `orderSchedule`; the Gantt and the card panel each keeping their own
"+120" is how two live orders once fell off the chart. Tests:
`node_modules/.bin/jiti scripts/check-delivery-schedule.ts` and
`scripts/check-arrivals.ts`, under `TZ=Asia/Shanghai` too.

**The emails have a second reader of that clock, and it does not import the
first.** `arrivalDay` in `netlify/lib/clientEmail.mjs` is the Netlify-side
`orderSchedule`: the functions run outside the Vite bundle, so they cannot
reach `src/lib`. The two must therefore answer the same day in the same order —
`arrived_at`, then the ETA, then ready + 50, then the plan's 120 — and the
hazard is that only one of them is updated. It has happened: the daily
panorama (`reportRows` in `netlify/lib/dailyReport.mjs`) was built before
migration 070 and never passed `etaOn`, so on 11 Dec 2026 it was about to tell
four people R$ 482.939 lands in December when 18 of those orders were on a
ship with an ETA of 17 January — **R$ 432 mil in the wrong month, with the
right date already in the database.** The fetch is the easy half to forget:
the field list in `daily-summary.mts` has to embed `card_shipping` or the
reader gets `undefined` and silently falls back to arithmetic. Any new
consumer of the clock needs both halves and a line in
`scripts/check-daily-report.mjs`.

The timeline groups its rows by that same arrival month (`monthGroups` in
`src/lib/orderRows.ts`) — by the **handover** month for a supplier login,
because the leg to Brazil is not theirs. Orders with no anchor have no bar and
no month, so they sit in a "No date yet" block rather than vanishing, which is
the hole that swallowed a R$ 95.600 order in the Sales panel. The blue leg is
the time the art spent with the client, from the **first** approval sent to the
**last** signature, because the wait between rounds is wait too; `null` days
means "not recorded" and must never render as 0 — the approval link only exists
since Sept 2026 and what went by WhatsApp before it left no trace.
`approval_requests` is Redantex-only at the database, so a supplier login gets
an empty map and the blue leg simply does not exist for them. Test:
`scripts/check-timeline-groups.ts`, which caught the art window being measured
in UTC instead of São Paulo — a link sent at 00:56 UTC was sent the previous
evening in Brazil, and the span was one day short.

**Duplicating a card copies the specification, and the list of what that means
lives in one file.** Doani duplicates to quote the same piece with DEQI *and*
Sconcept, so the copy carries the spec and the items while the purchase price,
the documents and every clock stay behind — `COPIED_FIELDS` / `DROPPED_FIELDS`
in `src/lib/cardCopy.ts`. It was a hand-written list inside the button until
Dec 2026 and had already gone stale twice: the material codes were added in 041
and never appended, and `size`, `tags`, `logo_positions`, `client_id` and the
salesperson were never there at all. **The items were not copied at all** — a
27-line card opened empty and the duplication looked like it had worked.
`scripts/check-card-copy.ts` reads `information_schema` and fails on any column
of `cards` that is in neither list, so **a new column has to be classified**,
and it checks every field the copy writes against the real `card_items` and
`card_item_pricing` columns. The supplier is chosen in the dialog before
copying, because `supplier_id` is what decides which supplier account can open
the card at all; an empty string there means "the same as this card", not "no
supplier", and `??` instead of `||` would have shipped a card neither account
could see.

**A piece keeps one reference number for life.** `allocate_card_ref` mints
`2026-10014` once and it survives promotion: `QUO-2026-10014` → `SMP-` → `ORD-`,
with `-R2` for a repeat run. Never generate refs client-side.

**Hiding a column in the UI is not protecting it.** `cards` and `card_items`
both have a SELECT policy whose condition is `true`, so every authenticated
account — including both DEQI logins — reads every column of every row through
the API. RLS filters rows, not columns. Anything a supplier must not see needs
its own table with its own policy: `card_item_pricing` is the worked example
(migration 025), and the gate trigger reads it as `security definer`.

**`viewer` means DEQI.** The role is the supplier. Redantex is `admin`/`member`.
DEQI sees only their 60-day production leg — the shipping leg to Brazil is
withheld, on the board and inside the card.

**A supplier row is a label; the login is what isolates.** Suppliers are
created in Settings since Dec 2026 (`Suppliers.tsx`), by `admin` only — the
policy raises `42501` on the insert and that message reaches the browser
verbatim unless the hook translates it, while the *update* refuses by
returning no row at all, with no error. Both halves are in
`useCreateSupplier`/`useUpdateSupplier`, and `scripts/check-supplier-admin.ts`
proves each with the real logins in a rolled-back transaction. Creating the
row grants nobody anything: what a supplier account may read is decided by
`users.supplier_id`, which only exists once someone creates the account.
Two things do **not** follow a new row: the name is not in `SUPPLIER_CLOCKS`,
so the card is read with DEQI's rule — 60 days of production plus 60 to Brazil
from sample approval, which is wrong by construction for a domestic supplier
with no voyage; and only DEQI and Sconcept have a colour, so the rest are
hashed onto `EXTRA_ACCENTS` by short name rather than all landing on the grey
that means "no supplier at all". Deleting is not offered on purpose:
`cards.supplier_id` has no cascade, so the database refuses it for a supplier
that has orders and allows it for one created by mistake — switching off keeps
the history either way.

**A dispute is a view, not a fourth board.** A quality problem (migration 073)
opens from a button inside the card and the card does not move: it stays in
Orders or Samples with its PI, its balance and its arrival, and `/disputes`
lists the same cards from another angle, the way Finance does. A fourth `board`
value would drop the order out of the Timeline, out of Finance and out of the
daily panorama — the hole that swallowed a R$ 95.600 order in the Sales panel —
and the order is still real while it is being argued about. The board marks it
instead, from `useOpenDisputeCards`.

Three things the table's shape is deciding. **The agreement is a new line, never
a corrected price**: `credit_usd` is the abatement, and Finance subtracts it,
because lowering `unit_price_usd` would rewrite a proforma already issued and
already paid 40% against — the same reason `close_card_payment` refuses to
rewrite what was paid. **Everything in `disputes` is readable by that card's
supplier**, on purpose: they negotiated the credit, it is their money. So
nothing in reais goes in the table, and `check-disputes.ts` fails on any column
whose name smells of it — the day the cost to Redantex has to be recorded, the
place is its own table with its own policy, as the per-item sale price in 025.
**The replacement date is deliberately not wired to the delivery clock**: that
clock has two readers that do not import each other, and a third consumer needs
both halves plus a line in the report check.

The dispute's thread is the card's `comments` table with a `dispute_id` — one
column instead of a second chat, so mentions, notifications and the supplier's
own access come already built. The price is a filter that cannot be forgotten:
**`useComments` must ask for `dispute_id is null`** or the card's thread shows
the dispute's messages mixed into it, and the two hooks must not share a channel
name. Test: `node_modules/.bin/jiti scripts/check-disputes.ts`, which proves
with two different supplier logins that one reads its own dispute, the other
cannot tell it exists, and the supplier can reply but cannot write the
agreement — the insert refusing with 42501 and the update refusing with no row
and no error, both translated in `useDisputes`.

**Notifications are raised by triggers, not the client.** `notify_on_comment`
and `notify_on_status_change`. Both swallow their own failures on purpose: a
notification must never be the reason a comment or a move fails to save.

**The link preview is written at the edge, and it fails quietly.** One
`index.html` answers every address and no crawler runs JavaScript, so a client
approval link used to unfurl in WhatsApp as the internal English name over a
stretched app icon. `netlify/edge-functions/approval-preview.ts` swaps the tags
between the `<!-- og:start -->` / `<!-- og:end -->` markers for that client's
name, and `netlify/functions/approval-card.mts` draws the 1200×630 card from
the same token. Three things break it without raising anything: **moving or
minifying away a marker** (every link reverts to the internal name), **a
`font-family` that does not match the name table inside the .ttf** — resvg
falls back to whatever else is loaded and renders a perfectly fine card in the
wrong typeface — and **shipping woff2**, whose decoder panics on some files
(Cormorant's did). `public/og/` therefore holds TTFs with normalised name
tables, and the function fetches them, the logo and the wasm from the site's
own origin rather than trusting where a bundler puts a file at runtime. Both
pieces fail open: any error serves `/og/card.png` or the page untouched.
`node scripts/check-og-preview.ts` covers all of it, including the silent
font fallback; `node scripts/build-og-card.mjs` regenerates the two fixed
cards, which are committed.

**The client's pages are Portuguese inside an English document, and Chrome
noticed.** `index.html` declares `lang="en"` because the interface is English,
but `/aprovar/*` and `/verificar*` are written for a Brazilian client. Chrome
saw English declared, read Portuguese on screen, guessed **Spanish** and
translated Spanish→Portuguese over it: "enviou" came out "inveja" and "aceite"
came out "óleo" — *aceite* is cooking oil in Spanish. It reached a client's
screen. On a page where someone signs a term this is not cosmetic: the
snapshot that becomes the hash is built from the constants, not the DOM, so
the record stayed honest, but the person was reading something else. The same
edge function now sets `lang="pt-BR"`, `translate="no"` and the notranslate
meta for both paths, and `usePortuguesePage` repeats it from inside the app
and undoes it on unmount so the hub stays English. Any new page written in
Portuguese needs both, and neither is visible until a browser with a
Portuguese locale opens it.

## Running SQL

```
node ~/.rdx-dbtool/db.mjs "select ..."          # inline
node ~/.rdx-dbtool/db.mjs -f migration.sql      # a file, wrapped in a transaction
```

Credential in `~/.rdx-db-url` — read it, never print it. `psql` is not
installed. **Do not run the whole `scripts/check-*` suite back to back**: each
script opens its own connection, and somewhere past the tenth the database
stops granting them. The scripts then die on `ETIMEDOUT` and a runner that
only looks at the exit code reports a wall of failures that are not failures.
Space them out, or run the ones the change touches. Write every schema change as a numbered file in
`supabase/migrations/` even though nothing replays them automatically, and
**verify independently after applying** rather than trusting the success
message.

## Deploying costs real money

A production deploy costs roughly **15 Netlify credits**, against 1000 per
month — about 66 deploys, and 59 were spent in the first two weeks of one
period by pushing after every individual change.

**Batch the work and push once**, at the end of a task or a session, not after
each edit. `netlify.toml` already skips builds when only docs, migrations or
CLAUDE.md changed, but that is the small half of the fix; the habit is the
other half. Serving the site is free by comparison — bandwidth and compute
together came to under 2 credits in a month.

**A pushed commit is not a deployed commit, and the difference is invisible.**
On 8 and 9 Nov 2026 two deploys were cancelled and the site served a month-old
build while GitHub showed everything merged. The cause was the ignore command
above: when the build cache is gone — it expires on its own after a few weeks
without a deploy — Netlify fills `CACHED_COMMIT_REF` with **the very commit
being built**, so `git diff` compares a commit with itself, finds nothing, and
cancels. The trap feeds itself, because a cancelled build writes no cache and
the next one falls the same way. The guard in `netlify.toml` now builds
whenever that ref is empty or equal, and the dashboard's word for this is
**"Canceled"**, which reads like a decision rather than a failure.

So **verify the deployed content, not the push**: fetch the site and look for a
string from the change. A frontend change moves the bundle hash in
`dist/index.html`; a change under `netlify/lib` does not move it at all, and
there the only proof is the behaviour — the next scheduled run, or the
function's own `job_runs` line.

## Known open issues

- **Two RLS policies are wide open**: `cards` ("Members can update cards") and
  `card_items` ("upd") both allow any authenticated user to update any row.
  DEQI can change prices, quantities and deadlines. Added in the dashboard.
- **Deadlines show a day early** for the Brazilian side. Deferred deliberately —
  the obvious fix (pinning to São Paulo) breaks the supplier's view instead.
- **Notifications are in-app only.** No email, no push. Closed tab, no signal.
- ~~`012_suppliers.sql` is written but not applied.~~ **Closed, and this entry
  was wrong.** The file never ran as a file, but everything in it exists —
  built by hand in the dashboard as 031/032: the `suppliers` table, the unique
  index on `lower(short_name)`, `supplier_id` on `cards` and on `users`, and
  the policies built on `current_user_is_redantex()` / `current_user_supplier()`.
  Isolation is by **role**: `admin`/`member` is Redantex and reads everything,
  `viewer` reads only rows whose `supplier_id` is its own. Measured 17 Dec 2026
  with the real logins, each asking the database as itself: DEQI 74 cards, the
  two suppliers added that day 0 each, and every one of them 0 sale prices, 0
  shipping rows, 0 clients and exactly 1 supplier row — their own. **The trap
  that remains is the role, not the policy**: a login created in the dashboard
  is born `member`, which *is* Redantex, so a supplier account reads every
  price of every supplier until someone sets `role = 'viewer'` and
  `supplier_id`. That happened on both accounts created on 17 Dec. Artwork is
  the exception and is its own entry below — the `attachments` bucket is
  public, so files are protected by nothing.
- **`value_brl` is hidden in the UI, not protected.** RLS filters rows, not
  columns, so a supplier reads every column of **its own** cards — the sale
  margin included — through the API. (The row filter is real since 031: it is
  the other suppliers' cards they cannot see, not their own columns.) The real
  fix is the one applied to the per-item
  sale price in 025 — its own table with its own policy. Doani chose speed for
  the card-level field; it is still open.
- **The `attachments` storage bucket is public.** The client dutifully mints
  signed URLs, but anyone holding a file path reads it unauthenticated and the
  link never expires. Paths are UUIDs, so this is obscurity, not access
  control. Same family as `value_brl`.
- ~~Material codes have no columns.~~ **Closed, and this entry was wrong for
  a while.** `outside_material_code` / `inside_material_code` are real columns
  on `cards`, filled on 32 and 26 of the 34 open orders; `splitMaterialCodes` /
  `mergeMaterialCodes` are gone and no `description` still carries the labelled
  lines. Checked 4 Oct 2026, while widening the timeline export — reading the
  description, as this file said to, would have returned nothing. The lesson is
  the one at the top: **probe the real schema**, including when this file is
  the thing telling you otherwise.
- **Deleting a card deletes the client's signature with it.**
  `approval_requests.card_id` and `approval_signatures.request_id` are both
  `ON DELETE CASCADE`, so removing a card silently destroys the approval that
  card's client signed — the name, the CPF, the IP, the timestamp and the hash
  of what was on screen. It has already happened once: card `SMP-2026-10103`
  was deleted on 30 Sep 2026 and took Ana Caroline Verardi's approval of the
  same afternoon with it, with no warning and nothing left in `activity_logs`.
  The nightly backup (iCloud, `BACKUP HUB`, 20:00) does include
  `approval_signatures`, so anything signed before the last run survives; that
  one did not. Doani was shown the options and chose to leave the rule as it
  is. Archiving a card, rather than deleting it, keeps the proof.
- Orphaned images sit in storage from item uploads that failed before `e93dc72`.
