# CLAUDE.md — AQHA Live Scoring

## What this project is

A live scoring web app for Australian Quarter Horse Association (AQHA) shows,
built for a show coordinator in NSW, Australia. Spectators watch live scoring,
the current draw, and scratches in real time on their phones; coordinators run
the whole show from a protected dashboard. The deployed app is branded
"HCQHA Live Scoring" (Hunter Coast Quarter Horse Association, an AQHA-affiliated
club) — `app/layout.js` metadata and the home page header both say HCQHA.

The owner of this project is the show coordinator and is NOT a developer —
explain changes in plain language, avoid jargon, and never assume knowledge of
git, terminals, or programming. Prefer making changes directly and opening a
PR with a clear plain-English description.

## Stack & architecture

- **Next.js 14 (App Router, JavaScript, no TypeScript)** — deployed on Vercel,
  auto-deploys from the main branch of this GitHub repo.
- **Supabase** — Postgres database, auth, realtime, and storage. Most pages
  are `"use client"` and talk to Supabase directly from the browser via
  `lib/supabaseClient.js` using `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- **Thin server layer (`app/api/`)** — exists only for the few things that
  must run server-side: creating/validating online registrations, the Square
  payment webhook, a manual "force-approve" route (staff JWT required — the
  route verifies the caller's Supabase token via `auth.getUser()`), a
  registration status lookup for the success page, and a push-subscribe
  route. These use a service-role admin client
  (`app/api/_lib/registrations.js`, `SUPABASE_SERVICE_ROLE_KEY`) that
  bypasses RLS. Everything else stays client-side with the anon key.
- **Security model**: Row Level Security — anyone can read the *show* tables
  (spectators need no account); only authenticated users (show staff, created
  manually in the Supabase dashboard under Authentication → Users) can write.
  Exceptions (schema-v16): `registrations`/`registration_entries` are
  staff-read-only (they hold names + emails; the public success page goes
  through `app/api/registrations/status`), and `push_subscriptions` is not
  publicly accessible at all (subscribe goes through `app/api/push/subscribe`).
  API routes use the service-role key intentionally to act on behalf of
  unauthenticated exhibitors. Public sign-ups should stay disabled in the
  Supabase dashboard — any authenticated user can write.
  **Committee read-only accounts (schema-v48)**: logins listed in
  `staff_viewers` see everything but can change nothing — RESTRICTIVE
  policies block their INSERT/UPDATE/DELETE on every staff-writable table
  (and storage uploads), staff-JWT write routes check
  `isCommitteeViewer()` (`app/api/_lib/registrations.js`), the send-push
  edge function refuses them (redeploy needed when that file changes), and
  `app/components/ReadOnlyBanner.js` shows the read-only notice on staff
  pages. Staff manage logins from `/coordinator/staff` ("Staff access"
  toolbar button) via `app/api/staff/users` (staff JWT; GET open to
  viewers, writes full-access only; uses the service-role auth admin API
  to list/create/delete logins and toggles `staff_viewers`; you can never
  remove or downgrade YOUR OWN login, so one full-access admin always
  remains). The SQL snippets at the bottom of the migration file still
  work as a fallback. **schema-v66** grants service_role write access to
  `staff_viewers` (v48 granted SELECT only, so every read-only create /
  toggle failed with "permission denied" — owner's report, Oct 2026); the
  route's GET reports `viewers_writable` (a no-op delete probe) and the
  page shows a "run v66" banner until it's true, and a read-only create
  whose viewer row can't be written deletes the fresh login again rather
  than leaving it with full access.
- **Member accounts (schema-v25)** — the `/account` member portal. CRITICAL
  INVARIANT: members are never Supabase auth users (see the security model
  above — any authenticated user has staff-wide write). Member sessions are
  app-managed instead: a 6-digit code emailed via Resend
  (`sendLoginCodeEmail`) proves email ownership → a `member_sessions` row +
  httpOnly `member_session` cookie (90 days; the cookie holds a random token,
  the DB only its sha256 hash; codes are also stored hashed, single-use,
  10-min expiry, 5 attempts, 60s resend cooldown). An optional **password**
  (set from the portal once signed in) is a second way to earn the same
  session: scrypt-hashed via `app/api/_lib/passwords.js` (Node built-in, no
  dependency), locked for 15 min after 10 wrong guesses. The emailed code
  always works and clears the lock — it IS the forgot-password flow, so
  there is no separate reset path. All `app/api/account/*`
  routes (`app/api/_lib/memberAuth.js`) verify the cookie, then use the
  service-role client, scoping every query to `club_members` rows whose
  email matches the account (ilike, wildcards escaped — the same email-as-
  identity rule as `hasCurrentMembership`). Known looseness, accepted: a
  staff member manually adding a member with someone's email hands those
  rows to that email's login. Ownership failures return 404, request-code
  always returns ok (no email enumeration).
- **Realtime**: pages subscribe to postgres_changes on the tables they care
  about (`entries`, `classes`, `events`, `registrations`, `horses`,
  `horse_registrations`, `high_points`) and simply re-fetch on any change.
- **Payments (Square)** — all payment links are created through
  `app/api/_lib/squarePayments.js` (`createSquarePaymentLink()`), which picks
  its credentials in this order: (1) the club's OAuth connection
  (schema-v31 `square_connection` table, service-role only — created via the
  "Connect Square" button on the coordinator Registrations page, routes under
  `app/api/square/`: connect [staff JWT] → Square authorize → callback
  [state-cookie CSRF check] stores access/refresh tokens; access tokens are
  auto-refreshed when <3 days from expiry), else (2) the club's own
  `SQUARE_ACCESS_TOKEN` env var — the original setup and permanent fallback,
  so payments never break if the connection is absent. **No checkout
  carries a Square app fee any more** (owner's decision, Oct 2026). The
  website fee used to ride each OAuth checkout as
  `checkout_options.app_fee_money` (paid by Square to the account that owns
  the OAuth application — the developer's), but Square's hosted checkout
  drops Apple Pay from any link carrying an app fee (owner's tests, Oct
  2026 — identical $1 links with and without `app_fee_money` in Safari on
  an iPhone and an iPad: the fee-free link showed Apple Pay + Google Pay,
  the fee-carrying link Google Pay only; link style made no difference),
  and the fee could never apply to PayPal. It is now recorded per payment
  in the **website fees ledger** (schema-v60, see "Website fees" below)
  and billed to the club monthly. Every link still requests
  `accepted_payment_methods { apple_pay: true, google_pay: true,
  afterpay_clearpay: true }` (Apple Pay needs Safari on an Apple device
  with a card in Wallet; **Afterpay** — owner's instruction, Oct 2026, it
  is switched on in the club's Square account — appears only when the
  account has it enabled and the amount is within Afterpay's limits; the
  checkout buttons read "💳 Card / Afterpay (Square)"). The
  PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS OAuth scope stays in the list so the
  existing connection never needs re-authorising. The Health page's
  "Digital wallets" tool (`app/api/square/wallets-check`, staff JWT) makes
  + deletes a $1 link and reports the echoed accepted_payment_methods (and
  `app_fee_cents`, expected 0, as a canary).
  Env vars for the connection: `SQUARE_APP_ID`, `SQUARE_APP_SECRET`. NOTE:
  once OAuth is live, the webhook subscription (and
  `SQUARE_WEBHOOK_SIGNATURE_KEY`) must belong to that same Square
  application.
  Staff can issue **refunds** (full or partial) from the coordinator
  Registrations page via `app/api/registrations/refund` (staff JWT) →
  `refundSquarePayment()` in `squarePayments.js` (Square Refunds API, uses the
  already-granted PAYMENTS_WRITE scope on the registration's
  `square_payment_id`); schema-v36 records `registrations.refunded_cents` so
  the page can show the running total and cap further refunds. Staff can also
  "Record refund given outside Square" (a `manual` flag on the same route) to
  log a cash/bank-transfer refund without calling Square. Removing the entry
  from a class stays a separate manual step (Delete/Scratch on the dashboard).
  **Refund confirmation (schema-v52)**: every refund is also appended to
  `registrations.refund_log` (jsonb {amount_cents, at, method
  square|manual, refund_id, status, reason, by}); Square refunds are
  created PENDING and settle to COMPLETED later, so the page lists each
  refund with Square's id + status and a "↻ Check with Square" button
  (`check: true` on the same route → `getSquareRefund()` GET
  /v2/refunds/{id}, updates the log). Pre-v52 refunds have no reference —
  the page says to confirm those in the Square dashboard.
  `app/api/registrations/create/route.js` creates a
  Square Payment Link (online-checkout) for paid class entry fees; the
  webhook (`app/api/webhooks/square/route.js`) verifies the HMAC signature
  (fail-closed: rejects everything if `SQUARE_WEBHOOK_SIGNATURE_KEY` is
  unset or the signature is missing/invalid; timing-safe compare; checks the
  paid amount covers the registration total) and approves the registration
  when `payment.updated` reports COMPLETED. `approveRegistration()` claims
  the registration (pending → paid) atomically first, so webhook retries
  can't double-create entries. Free events (entry fee $0) skip Square
  entirely and auto-approve. Env vars: `SQUARE_ACCESS_TOKEN`,
  `SQUARE_LOCATION_ID`, `SQUARE_ENVIRONMENT` (sandbox|production),
  `SQUARE_WEBHOOK_SIGNATURE_KEY` (required — webhook refuses without it),
  `NEXT_PUBLIC_BASE_URL`. Membership payments (schema-v23) flow through the
  same webhook: an order that doesn't match a registration is looked up in
  `club_members` and marked paid (→ awaiting committee approval) via
  `markMembershipPaid()` in `app/api/_lib/memberships.js`.
- **PayPal (schema-v58)** — the second way to pay, chosen by the buyer at
  checkout ("💳 Card (Square)" / "PayPal" buttons on the entry form,
  membership form, raffle page and the clinic balance buttons on the
  registration success page; shown only when `/api/payments/options` says
  PayPal is on = `PAYPAL_CLIENT_ID` + `PAYPAL_CLIENT_SECRET` set AND
  schema-v58 run). Owner's decision, Oct 2026. `app/api/_lib/paypal.js`
  (Orders v2, plain fetch, no SDK): `createPayPalOrder()` → the buyer goes
  to PayPal's approve link → PayPal returns them to
  `app/api/paypal/return?next=<our success page>` (PayPal appends
  `token=<order id>`), which CAPTURES the order (the moment money moves)
  and settles it; `app/api/webhooks/paypal` (verified with PayPal via
  `PAYPAL_WEBHOOK_ID`; fail-closed) handles CHECKOUT.ORDER.APPROVED
  (capture + settle — the buyer closed the tab) and
  PAYMENT.CAPTURE.COMPLETED (settle) as the safety net. **Settlement is
  shared**: `app/api/_lib/settlement.js` `settleCompletedPayment(db,
  payment, orderId, { provider })` is the Square webhook's logic moved
  verbatim (registrations → approveRegistration, clinic balances,
  raffles, memberships); PayPal captures are translated into Square's
  payment shape by `paymentFromCapture()`. **Storage**: the existing
  `square_order_id` / `square_checkout_url` / `square_payment_id`
  (+ `balance_square_order_id` / `balance_order_ids`) columns hold the
  PayPal order id / approve URL / capture id too — the column names stay;
  v58's `payment_provider` ('square' default | 'paypal') on
  registrations, club_members and raffle_orders, plus
  `registrations.balance_payment_provider`, say which provider
  (`saveCheckout()` in paypal.js writes them, tolerating a pre-v58
  database for Square; PayPal is refused there). Balance part-payment
  log entries carry `method: "paypal"`. Refunds: `registrations/refund`
  branches on `payment_provider` (`refundPayPalCapture` /
  `getPayPalRefund` on the capture id; log `method: "paypal"`); the
  staff Registrations page shows a PayPal badge and provider-named
  buttons. PayPal payments earn the same website fee as Square ones
  (ledger, schema-v60). Env: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`,
  `PAYPAL_ENVIRONMENT` (live|sandbox, default sandbox),
  `PAYPAL_WEBHOOK_ID`; `PAYPAL_API_BASE` overrides the host for tests.
  Health page lists all of them + the v58 probe.
- **Booking confirmation email** — after `approveRegistration()` creates the
  real `entries` rows and marks the registration paid, it sends an app-owned
  booking confirmation through Resend. This is separate from Square's payment
  receipt/invoice email. Email failures are logged but do not block entry
  placement. Env vars: `RESEND_API_KEY`, `BOOKING_EMAIL_FROM`, optional
  `BOOKING_EMAIL_REPLY_TO`.
- **Push notifications** — full web-push stack: `public/sw.js` (service
  worker), Supabase Edge Function `supabase/functions/send-push` (Deno +
  `web-push`, VAPID keys as function secrets; requires a signed-in staff JWT
  — rejects the bare anon key), `push_subscriptions` table (not publicly
  accessible; the opt-in "Notify me" button posts to `app/api/push/subscribe`),
  spectator opt-in via `NEXT_PUBLIC_VAPID_PUBLIC_KEY`. The coordinator
  dashboard's `triggerPush()` helper calls the edge function on score saves,
  scratches, and "now showing" changes. iPhone requires the site added to
  Home Screen.
- **Styling**: plain CSS in `app/globals.css` with CSS variables. Western
  show-program aesthetic: paper #FBF8F2, leather #3A2A1C, brass #A8843C,
  clay #C24A2E. Fonts: Zilla Slab (display) + Archivo (body) via Google Fonts.
  Keep this look — do not switch to Tailwind or a component library.
- **Global nav**: `app/components/BottomNav.js` — sticky bar on every page
  (Events / High Pts / Registry / Members / Staff), rendered from
  `app/layout.js`. The Members tab opens the `/account` sign-in portal
  first; joining (`/membership`) is linked from beneath the sign-in card.

## Pages

- **Staff menu row** (`app/components/StaffNav.js`, rendered from
  `app/layout.js` under the main nav; owner's request, Oct 2026): a second
  row that appears ONLY with a staff session, holding the club-wide tools
  that aren't about one show/clinic — Events (dashboard), Memberships,
  Revenue, Raffles, Website fees, New numbers, Staff access, Health.
  Hidden on the gate and judge pages (those links go to non-staff).
  Event-specific tools stay in the dashboard's `ToolSection`s.
- `app/coordinator/revenue/page.js` — staff **Revenue** page: every
  payment the club received, month by month (Sydney time), built
  client-side from `registrations` (first payment split into show entries /
  clinic booking, camping & yards, ground/admin fees, day membership,
  replacement numbers; deposit-plan balance payments from
  `balance_payments`; refunds from `refund_log` as negative lines),
  `club_members` (paid/approved with a fee; by-hand when no Square order)
  and `raffle_orders` (paid). "All months" = month × type table; a month =
  totals by type / payment method / event + every line; Print + CSV. Dates
  come from `paid_at` (**schema-v67** adds `registrations.paid_at` and
  `club_members.paid_at`, backfilled; set by `approveRegistration`,
  `markMembershipPaid`, the Memberships page's mark-paid / manual add and
  the renew route, each tolerating a pre-v67 database) and fall back to
  created/approved dates. Reports gross amounts — Square/PayPal processing
  fees are not deducted.

- `app/page.js` — public home: list of events (status badge per the
  lifecycle below) under two separate headings, **Shows** and **Clinics**
  (owner's rule, Sept 2026 — one mixed list confused spectators). Each
  heading lists only what's coming up or on now; that section's COMPLETED
  events sit in a collapsed "Completed shows/clinics (n)" `<details>`
  (owner's rule, Sept 2026 — they used to be listed inline, faded), and
  cancelled/archived events keep their own `<details>` at the bottom.
  Links to
  Schedule (closed/live/completed SHOWS only — clinics have no run sheet)
  and Register (open events; "Book a spot" wording on clinics).
- `app/event/[id]/page.js` — public spectator view: live "now showing" banner
  (current horse, draw position X of Y excluding scratches, progress bar),
  per-class scoreboards (placed by score desc, pending in draw order, SCR rows
  struck through), pattern link if `classes.pattern_url` is set, push
  notification opt-in. For `event_type = "clinic"` events this renders a
  completely different registration-focused view instead (see Clinics below).
- `app/event/[id]/schedule/page.js` — public class-by-class run sheet,
  grouped by `classes.day` for multi-day shows, with live progress bars.
- `app/event/[id]/register/page.js` — public online entry form. Lets
  exhibitors pick classes, fills back number/horse/exhibitor (or just a name
  for clinics), shows remaining spots per class, calculates the total entry
  fee, and submits to `app/api/registrations/create`. Disables/hides classes
  that are full; shows "Sold out" if every class is full. Two entry modes
  on shows: **One by one** (one class per row) and **By horse**
  (`multiHorses` — a block per horse, each with its own class picker,
  "+ Add another horse"; owner's rule, Sept 2026 — families with several
  horses used to need one registration and one checkout per horse). Both
  flatten to the same per-class entry list the server has always taken.
  The horse / rider association-number sections COLLAPSE to a one-line
  "AQHA Q96424 · PHAA 19752 · filled from the registry — Edit" summary when
  the registry auto-filled them (`horse_regs_auto` / `rider_regs_auto` on
  the entry, cleared when the back number or exhibitor changes; owner's
  rule, Sept 2026 — the full form only shows when there's something to
  type: unknown number, or no numbers on file).
- `app/event/[id]/register/success/page.js` — post-checkout confirmation;
  polls the registration every 2s (up to 15 times) until the Square webhook
  marks it paid, then shows the confirmed entries.
- `app/coordinator/page.js` — staff only (Supabase email/password auth): the
  main run-the-show dashboard. Create events/classes/entries, score the
  current entry (auto-advances; auto-completes class and promotes the next
  one), scratch/restore entries, reorder pending draw, reorder upcoming
  classes, start/complete classes, revert event status, Excel import/export,
  pattern upload, link to registry/registrations, "End event"/"Archive".
  **One live class at a time** (owner's report, Nov 2026 — two classes
  were live at once during a show): `completeClass` only auto-starts the
  next class when the class it completed was the LIVE one and no other
  class is live (✓ Mark completed on an upcoming class used to start the
  next one too); the gate and judge routes apply the same "nothing else
  live" rule. `reopenClass` also takes a LIVE class back to upcoming (⋯ →
  "Take out of the ring"), a red banner lists the live classes with "Back
  to upcoming" buttons whenever more than one is live, and Start refuses
  while several are.
  **Toolbar layout** (owner's report, Oct 2026 — four open rows of ~30
  buttons were "way too cluttered"): one always-visible quick row (the
  next status step — Open entries / Close entries / Go live / End event —
  plus Day entry, Enter results, Registrations, Edit event, + Add class,
  Push all HP when relevant) and four tap-to-open `ToolSection`s (Show
  day, People & money, Setup & data, Event status — the last holds the
  revert buttons and the red Cancel/Delete). Open/closed state is
  remembered per browser in localStorage `coordinator-toolbar-sections`.
- `app/coordinator/registrations/page.js` — list of online registrations for
  an event (paid vs pending, revenue total, entry count), expandable per
  registration, with a "force-create entries" button for when a Square
  payment was confirmed manually but the webhook didn't fire. The event
  picker groups shows and clinics into separate `<optgroup>`s (same on the
  dashboard's header picker) and a Show/Clinic tag under it says which kind
  is on screen.
- `app/coordinator/ImportEntries.js` — bulk import from .xlsx/.csv via SheetJS.
  Forgiving header mapping (e.g. "Back No"/"back#" both work; "Rider"/"Shown
  By" map to exhibitor). Preview-before-commit; creates missing classes when
  a Class Name is provided; skips bad rows with warnings. Template for
  secretaries: `entry-import-template.xlsx` in repo root.
- `app/coordinator/ImportClasses.js` — bulk class-list import (no entries,
  just classes) so exhibitors have something to pick from when registering
  online before the secretary has full draw data. Maps a "Type" column to
  scoring mode, including the two TBC variants. **Re-uploading an updated
  list** (owner's report, Nov 2026 — the changes were hard to see and
  booked classes had to keep their bookings): `lib/classImportPlan.js`
  plans the import BEFORE anything is written — `autoMatch` (number+name,
  category+name, name; each existing class claimed once), `suggestLinks`
  (a new row with the same number as an unmatched class and a similar
  name = a likely rename), `buildPlan` (added / changed field-by-field /
  unchanged / in the program but not in the file, plus `finalOrder`, which
  keeps a left-out class right after the class it used to follow, and
  duplicate class numbers). The modal loads the event's classes with
  booking counts (non-scratched entries + pending online registrations)
  and shows "n new · n changed · n unchanged · n not in the file (kept)",
  "n booked" badges, old → new values, and a dropdown on each new class to
  link it to an existing one (rename instead of add, so its bookings move
  with it). Nothing is ever deleted; updates keep the class id, so every
  booking stays attached; the Type is never changed on a class that is
  live/completed or already has results; a capacity below the bookings is
  flagged (nobody loses a place).
- `app/coordinator/program/page.js` — staff **Program builder** ("📋 Program
  builder" toolbar link, shows only): the whole running order on one screen
  with ＋ strips between classes to add/rename/remove section headings
  (`classes.program_category`, applied to the contiguous group — adding one
  mid-section splits it) and breaks (`program_break_before`/`_after`), plus
  ▲▼ reorder that renumbers `sort_order` event-wide and swaps the moved
  classes' layout fields so headings/breaks stay at their time slot instead
  of travelling with the class. Links to the printable `/event/[id]/program`.
  **Program presets (schema-v49)**: the page also saves/applies shared
  presets (`program_presets` table — name + jsonb items snapshot of the
  program: num/name/day/scoring_mode/capacity/hp_category/headings/breaks +
  championship links stored by class NUMBER, remapped to fresh ids on
  apply; judges and hidden classes excluded). Applying to an EMPTY event
  creates all the classes; applying to an event that already has classes
  only copies headings/breaks onto matching class numbers (never creates
  or deletes classes). Public read / staff write, with the v48 viewer
  write-block re-declared inside the v49 file (guarded — re-run v49 after
  v48 if run out of order).
- `app/registry/page.js` — permanent registry, two tabs: **Horses** (public
  read, staff edit, back number permanent for life, multi-club registrations,
  bulk import) and **Riders** (public read, staff edit — name, member number,
  category, notes).
- `app/highpoints/page.js` — season high-points leaderboard, separate for
  horses and riders, category tabs (seasons are an always-expanded list
  down the LEFT of the page — `.hp-layout`/`.hp-seasons` in globals.css,
  chip row on phones — owner's rule, Sept 2026: the old header dropdown
  hid which seasons existed), CSV import matching the club's existing
  spreadsheet format (season detected from the title row), manual add/edit/
  delete for staff. Self-service "create this table" instructions shown if
  the `high_points` table/migration hasn't been run yet. There is ONE
  leaderboard (owner's rule, July 2026 — the per-breed tabs from schema-v24
  were removed): a horse registered with more than one association earns
  points separately under each breed BY NAME — e.g. "Harry High Pants (QH)"
  and "Harry High Pants (Paint)" are two leaderboard entries.
  `pushToHighPoints` looks up `horse_registrations` by back number and
  splits automatically (club → suffix map `BREED_SUFFIX` in
  `app/coordinator/page.js`: AQHA→QH, PHAA/APHA→Paint, AAA/APHCA→Appaloosa,
  unknown clubs keep their code; no registrations = plain name). A
  BREED-SPECIFIC class (name/program heading mentions QH/Quarter Horse,
  Paint/Paint Bred, Appaloosa or Other Breeds — `breedOfClass()`) credits
  ONLY that breed's name, so a dual QH/Paint horse's QH halter wins never
  land on "(Paint)" (owner's report, Sept 2026 — both names were getting
  the sum); breed-neutral classes (Showmanship, HUS, Trail…) credit every
  registered breed. Rows still
  store `breed = 'AQHA'` (the v24 column stays as the storage default, with
  the legacy no-breed fallback for pre-v24 databases); rows under other
  breed values are no longer displayed. **Two-judge shows push one column
  per judge** (owner's rule, Sept 2026 — judges are never combined):
  `pushToHighPoints` stores each judge's points under show_name
  `"<event> · J1"` / `"<event> · J2"` when any class in the event has a
  judge2 (single-judge shows keep the plain event name); the leaderboard's
  `showLabel` renders those as "Mar '26 J1" / "Mar '26 J2" side by side
  (same show_date, so they sort together), the Total sums both, and the
  push's stale-row cleanup covers the plain and both per-judge names so a
  re-push migrates an older combined column. Each leaderboard row shows
  the registry number under the name (horse back number from `horses`,
  rider association numbers from `riders`/`rider_registrations`; breed
  suffix stripped before the name match; decoration only — no match, no
  line). Equal totals share a rank, shown as "1=", with the next rank
  skipping the tied places, and ties sort by name (owner's report, Oct
  2026 — three horses on 8 points were listed 1st, 2nd, 3rd in database
  order). **Removals stick (schema-v70)**: ✕ on a leaderboard row deletes
  that name's rows by id (so stray spaces/capitals can't miss) and records
  it in `high_points_removed` (season, category, entity_name; staff only);
  `pushToHighPoints` skips those names, and a staff-only "Removed from
  this leaderboard (n)" list under the table has Restore (owner's report,
  Nov 2026 — horses that left / double entries came back on every push).
  The same horse entered twice in one class (same back number, else horse
  name) is credited once per judge (its best result); a rider on two
  different horses still counts twice. **Category changes clean up**: editing a COMPLETED
  class's category re-pushes the old category without it (and the new one
  with it), via `pushToHighPoints(cls, { classesNow })`; pushing
  `{ hp_category, id: null }` for a category no finished class uses
  deletes this event's points in it, and "Push all HP" does that for every
  category the event still has rows in (owner's report, Nov 2026: setting
  a class to no category left its points on the leaderboard).
  Only COMPLETED classes WITH an `hp_category` are ever pushed; the
  dashboard flags an upcoming class that already holds results ("⚠ Has
  results but isn't completed") with an inline ✓ Mark completed button,
  and a completed class with results but NO category ("⚠ No HP category —
  results not counted", owner's report, Oct 2026) with a Set button that
  opens the **HP categories** toolbar tool: every category-less class
  pre-filled from `suggestHpCategory()` (`lib/hpCategory.js` — name +
  program heading; Open = blank), saved per class, then offers Push all HP.
- `app/membership/page.js` — public "Become a member" form (schema-v23):
  pick a membership type, contact details, optional horse details for the
  committee to review, then Square checkout (skipped when the fee is $0).
  When the chosen type covers more than one person
  (`membership_types.included_people` > 1, schema-v25 — e.g. Family = 4),
  the form also collects the extra people's names (optional; blanks can be
  added later in the member portal) into `club_member_people`.
  `app/membership/success/page.js` polls `app/api/memberships/status`.
  Membership seasons run 1 Aug – 31 Jul (`lib/membershipSeason.js`; July
  sign-ups count for the coming season and are valid immediately).
  Application flow: pending (unpaid) → paid (awaiting approval) → approved
  (staff) or rejected. Emails via Resend on payment and on approval.
  **Returning members skip the committee** (owner's rule, Aug 2026):
  `markMembershipPaid` auto-approves when the email's most recent DECIDED
  application (approved/rejected, any season) was approved — covering July
  renewals and re-joins; first-timers and last-rejected still get reviewed.
  Lookup failures leave it for the committee.
- `app/account/page.js` — member portal (schema-v25): sign in with email +
  password, or with an emailed 6-digit code (the default for first-time and
  forgotten-password sign-ins; see Member accounts above), then see
  membership status per season (with a "Finish payment" link for abandoned
  checkouts), edit contact details (not name/email — name is what the
  committee approved, email is the login identity), manage the people on
  the membership (capped at `included_people`) and their horses. Rejected
  applications are read-only. Lives under the "Members" nav tab.
- `app/coordinator/memberships/page.js` — staff: review/approve/reject
  applications (approve goes through `app/api/memberships/approve` so the
  welcome email sends), add members manually (cash/paper), **renew** an
  approved member into the next season in one click via
  `app/api/memberships/renew` (staff JWT — copies details, people and horses
  into a fresh approved `club_members` row for `signupSeason()`, no Square /
  no email, like a manual add; the "↻ Renew" button shows on approved rows
  whose season ≠ signupSeason()), edit membership
  types & pricing (incl. "people included" per type since v25; expanded
  rows list the people on each membership), and toggle "membership
  required to enter events"
  (`site_settings` key `membership_required`; separate include-clinics flag).
  "🖨 Print member list" opens `app/coordinator/memberships/print` — a
  printable A4 list of every PERSON on an approved membership for a season
  (applicant in bold, family members indented under them; full table or a
  "Names only" 3-column layout; `?season=` preselects; staff only).
  **HCQHA membership numbers (schema-v54)**: `club_members.hcqha_number`
  + `club_member_people.hcqha_number` — one permanent number per person,
  issued by `assignHcqhaNumbers()` (`app/api/_lib/memberNumbers.js`) on
  approval (`approveMembership`) and renewal, reused across seasons (the
  applicant by email lineage, family members by name within it; next =
  highest issued + 1, optional start number). "Assign HCQHA numbers" on
  the print page → `app/api/memberships/assign-numbers` (staff JWT)
  numbers everyone approved and unnumbered, oldest approval first.
  Shown as "HCQHA #123" on the member list, the Memberships page and the
  member portal.
  Enforcement is server-side in `app/api/registrations/create` (matches the
  contact email against an approved `club_members` row for the active
  season; fails open if the v23 migration hasn't been run). The entry form
  warns non-members early via `app/api/memberships/check` (boolean only).

## Database (supabase/schema.sql + migrations schema-v2 … schema-v71)

**Catch-up script**: `supabase/schema-catch-up.sql` is GENERATED (by
`scripts/build-catch-up-sql.mjs`, also the `prebuild` step) from `schema.sql`
+ every `schema-vNN-*.sql`, each wrapped in `catch_up_apply(file, version,
probe, sql)` — a temporary plpgsql helper that skips a file recorded in the
`schema_versions` table (file pk, version, how, last_result; no anon /
authenticated access), else evaluates the file's PROBE ("is the column /
table it adds already there?" — `PROBES` map in the build script) and
records it as "already in place", else EXECUTEs the file and records it.
One transaction: a failing step rolls everything back and names the file.
The Health page's "Copy SQL for the n missing updates" / "Copy the full
catch-up script" buttons build the same thing client-side from
`lib/schemaCatchUp.mjs` (HEADER/FOOTER/`buildCatchUpSql`) +
`lib/schemaCatchUp.generated.mjs` (STEPS, dynamic import). Rules: never
edit a shipped numbered file (it's recorded by filename and won't re-run —
add a new one); after adding a migration run `npm run catch-up` and commit
the regenerated files, and add a PROBES entry (not needed for grant-only
files, which are harmless to re-run). The early files (v2–v5, v10, v18)
are NOT re-runnable (unguarded `create policy`), which is why the probe
step exists. The v66 Health-page row is a `check` (async boolean via
`/api/staff/users` `viewers_writable`) rather than a `probe` select,
because a grant can't be probed from the browser.

- `events` — name, location, starts_on, ends_on, **status**: see Event
  lifecycle below, entry_fee_cents (per-class fee for online registration),
  ground_fee_cents + admin_fee_cents (schema-v34 — one-off fees charged on a
  person's FIRST paid registration for the event, matched by email and only
  waived when an earlier paid registration's `registrations.fees_cents` > 0;
  the entry form checks via `app/api/registrations/fees-status`),
  event_type: `show` | `clinic`, entries_open (legacy boolean, superseded by
  status, kept for backwards compatibility but unused).
- `events.break_until` + `break_label` (schema-v53) — **break timer**:
  staff (dashboard card above the scoring card, writes `events` directly)
  or the gate marshal (`/api/gate` actions `start_break` {minutes 1–240,
  label} / `end_break`) start a timed break; `lib/breakTimer.js`
  (`breakState`, `fmtClock`, `suggestedBreakLabel` — defaults to the
  program's next break heading) drives the yellow "⏸ Break — back at about
  10:15 · 12 min to go" banner at the top of the public event page, the
  gate page and the dashboard (all tick every 15 s; a past `break_until`
  is simply over). Starting one on a live show also sends a push.
- `gate_codes` — event_id (pk, cascade delete), code (schema-v44). Per-event
  gate-marshal access: the dashboard's "🚪 Gate access" button generates a
  long crypto-random token (NEVER stored on the publicly readable `events`
  table — this table has no anon access at all; staff + service role only)
  and shares `/event/[id]/gate?code=…`. The gate page verifies via
  `app/api/gate` action "check", then offers gate controls ONLY — mark the
  current TBC-draw horse called, scratch/restore, reorder the pending draw,
  finish the live class & start the next — via `app/api/gate`
  (service role; entry must belong to the event; completed classes are
  refused). Not a staff login.
- `classes` — event_id, num, name, judge, judge2 (optional second judge),
  status: upcoming|live|completed, sort_order, pattern_url, day (multi-day
  shows, default 1), scoring_mode (see Scoring modes below), capacity
  (spot limit for online registration — null = unlimited), hidden (schema-v38 —
  when true the class is kept but removed from the public event page, schedule,
  program, results and online entry; the "Close entries" flow offers to hide
  empty classes instead of deleting them, and staff reactivate them from a
  collapsed "Hidden classes" section on the dashboard), champ_feeder_ids +
  champ_take (schema-v43 — championship classes; see Championship classes
  below), result_sheets (schema-v45 — jsonb [{url, label}] photos of each
  judge's paper result sheet, uploaded from the class ⋯ menu into the
  patterns bucket under results/…, linked on the public Results page).
- `entries` — class_id, back_number, horse, exhibitor, draw_order, score,
  score2 (second judge's independent score), scratched bool, called bool
  (TBC draw mode — see below). "Current" entry of a live class = first entry
  by draw_order that's still pending for the class's scoring mode (no stored
  pointer — derived by `firstPending()`).
- `horses` (back_number UNIQUE — permanent for life, name, owner) +
  `horse_registrations` (horse_id, club, registration_number). A horse can be
  registered with multiple clubs (e.g. AQHA + PHAA Paint) and earns points
  with EACH club from the same class/placing.
- `riders` — name, member_number (legacy single number, kept in sync with the
  AQHA row), category (Amateur/Novice Amateur/Select/
  Beginner/Youth/EWD/Leadline/Non Pro/Open), notes. Independent of horses.
  `rider_registrations` (schema-v46 — rider_id cascade, club,
  registration_number, unique per club) mirrors `horse_registrations`: the
  entry form auto-fills a rider's numbers when the exhibitor name (or a
  typed number, if the name is blank) matches the registry, and
  `approveRegistration` copies declared rider numbers back in insert-only
  (creating the rider row if needed). The official scoring export reads
  these for the Rider/Owner number columns.
- `high_points` — season, category, breed (default 'AQHA', schema-v24),
  entity_type (horse|rider), entity_name, show_name, points. Unique on
  (season, category, entity_name, show_name, breed).
- `membership_types` — name, description, fee_cents, active, sort_order
  (schema-v23; public read so the join form can list them, staff write).
- `club_members` — season ('2026-2027', 1 Aug–31 Jul), membership_type_id +
  membership_type_name snapshot, member_name, email, phone, address,
  aqha_member_number, other_memberships, association_registrations
  (schema-v42 — jsonb list of {club, number}; members aren't all AQHA, so this
  replaces the single AQHA field with a horse-registry-style multi-club list,
  edited via the shared `app/components/ClubRegistrations.js`; the legacy
  aqha_member_number/other_memberships stay for old data and seed the list),
  emergency_contact_name/phone,
  interests, applicant_notes (fields mirror the club's paper/Google
  application form; the liability waiver text shown on the join page lives
  in `lib/membershipWaiver.js`), status (pending|paid|approved|rejected),
  total_cents,
  square ids, approved_at. Staff-only read (personal details) — public
  access goes through `app/api/memberships/*` routes. NOTE: the table is
  named `club_members` because schema-v18 already uses `memberships` for
  staff↔club login roles.
- `club_member_horses` — member_id (cascade delete), horse_name,
  back_number, breed, registrations, notes, number_fee_cents + number_fee_paid
  (schema-v39 — the $5 additional-horse-number fee; a member's first NEW number
  is free/covered by membership, each additional new number is $5, paid at
  signup checkout or marked owing when added later in the portal). Staff-only
  read like its parent. Members manage their own via `app/api/account/horses`
  (schema-v25). A member horse issued a BRAND-NEW number (membership
  application or portal add/edit) is also written into the official
  `horses` registry by `registerHorseInRegistry()` (`horseNumbers.js`;
  idempotent, never throws, parses the free-text registrations into
  `horse_registrations`) — owner's report, Sept 2026: reserved-but-
  unregistered member numbers read as "numbers skipping" in the Registry
  and the entry form couldn't match them. The coordinator **New numbers**
  page (`app/coordinator/numbers/page.js`) lists these plus show-entry
  new-number requests so staff can see who needs a tag made and who owes
  the $5, flags member horses whose number is missing from the registry,
  and offers "Add to registry" (per row / all) to backfill older ones
  client-side.
- `club_member_people` — member_id (cascade delete), name, person_type
  (adult|child), sort_order (schema-v25), email (schema-v40 — each person's
  own email; `hasMembershipForEvent`/`hasCurrentMembership` match it too, so a
  family member can enter events under their own address), aqha_member_number
  + phone + other_memberships (schema-v41 — each family member is their own
  exhibitor), association_registrations (schema-v42 — jsonb {club, number}
  list, same multi-club editor as the applicant). The extra people
  covered by a membership (the applicant is `club_members.member_name`, not a
  row here). How many fit is `club_members.included_people`, snapshotted at
  application time from `membership_types.included_people` (both v25). Staff
  edit members + these people (incl. emails) via `app/api/memberships/update`
  (staff JWT); members edit their own via `app/api/account/people`. NOTE:
  family emails are recognised at event entry but do NOT yet grant portal
  login (that stays keyed to `club_members.email`).
- `member_accounts` / `member_login_codes` / `member_sessions` — the member
  portal's login tables (schema-v25): account per lowercase email (plus
  optional scrypt `password_hash` + failed-attempt lockout fields), hashed
  single-use sign-in codes, hashed 90-day session tokens. Locked down like
  `push_subscriptions` — no anon OR authenticated access, service role only
  via `app/api/account/*`.
- `registrations` — event_id, contact_name, contact_email, status
  (pending|paid|cancelled), square_order_id/checkout_url/payment_id,
  total_cents, fees_cents (schema-v34 — the one-off ground/admin fee portion
  of the total), membership_basis (schema-v37 — how the entry satisfied the
  membership rule at creation: `member`|`annual_join`|`renewal`|
  `day_membership`|`not_required`; null on pre-v37 rows, which the coordinator
  Registrations page falls back to deriving from the members list). The badge
  answers "how did a non-member get in?" — `not_required` means the switch was
  off when they entered. Staff-read-only since schema-v16 (contains personal
  contact details); the public success page reads via
  `app/api/registrations/status`.
  Since schema-v32 also square_payment_link_id + cancelled_at + cancel_reason
  ('staff'|'expired'): staff can cancel a pending registration from the
  Registrations page, and pending ones auto-expire after 48h
  (`expireStaleRegistrations` — lazy sweep on new registrations and when
  staff open the page, no cron). Cancelling deletes the Square payment link
  (`deleteSquarePaymentLink`) so it can't be paid afterwards; if an
  undeletable old link IS paid, the webhook still creates the entries
  (approveRegistration claims anything `neq paid`, cancelled included —
  money and entries stay consistent).
- `registration_entries` — registration_id (cascade delete), class_id
  (cascade delete — schema-v10), back_number (nullable — clinics auto-assign
  sequentially on approval), horse_name, exhibitor, rider_registrations +
  horse_registrations (schema-v35 — jsonb lists of {club, number} pairs for
  points checking; [] = declared not registered, null = not collected;
  required on show entries, auto-filled from the registry by back number,
  and copied back into `horse_registrations` on approval), new_number
  (schema-v39 — true when the exhibitor asked for a brand-new number; surfaced
  on the coordinator New numbers page).
- `push_subscriptions` — endpoint (unique), p256dh, auth_key. Not publicly
  accessible since schema-v16; subscribing goes through
  `app/api/push/subscribe` (service role), and the send-push edge function
  reads/prunes with the service role.
- Storage bucket `patterns` (public read, staff write) for uploaded pattern
  files; `classes.pattern_url` holds the resulting public URL.

## Event lifecycle (schema-v9)

`events.status`: `pre_open` → `open` → `closed` → `live` → `completed` →
`archived`.

- **pre_open** — coordinator is setting up; not visible for entry.
- **open** — online registration form is live; exhibitors can submit entries.
- **closed** — entries closed, draw being finalised before the show.
- **live** — show is happening now; live scoring active.
- **completed** — show finished, results viewable.
- **archived** — hidden from the public home page; results still reachable
  via direct URL.

Revert buttons exist for accidental clicks: "← Back to pre-open" (from open)
and "← Back to closed" (from live, with a confirm dialog noting scoring in
progress isn't affected). `closed` can also move forward to `open` (reopen
entries) or `live` (start the show) without reverting.

## Scoring modes (`classes.scoring_mode`)

- **score** — 70-point scale, one horse at a time, live draw.
- **placing** — 1st/2nd/3rd etc, one horse at a time, live draw.
- **class_only** — everyone in the ring together, no live draw; placings
  entered after the class.
- **tbc** ("TBC draw") — horses go one at a time and the draw is visible live
  (uses `entries.called` to track who's been through the ring), but no score
  is entered live — results come from the judge's paperwork afterwards.
- **tbc_class** ("TBC whole class") — everyone in the ring together, no live
  draw, AND results come from paperwork later (the original single `tbc`
  mode before it was split).

`firstPending(entries, mode)` treats `entries.called` as "been through the
ring" in EVERY one-at-a-time mode (owner's rule, Sept 2026 — the gate
marshal calls the next horse on scored classes too; the coordinator types
the score in later): pending = `!called && score == null && !scratched`,
and a horse with a result has plainly been through as well (results typed
in or imported after the show never get the gate's tick). Rows that are
called-but-unscored show as "GONE · result pending" on the dashboard and
public page. The `mode` parameter is kept only for call-site
compatibility. This logic is duplicated (intentionally, no shared package)
across `app/coordinator/page.js`, `app/event/[id]/page.js` and
`app/event/[id]/gate/page.js` (plus the pending-draw filters in
`app/api/gate/route.js` and the schedule page) — keep them all in sync
when changing it. The dashboard scoring card has "✓ Been through — score
later" (marks called, same as the gate) and "↷ Skip for now" (moves the
horse to the end of the pending draw so it comes back). Separately, a horse counts as
**placed** (results list, not the pending draw) when EITHER judge gave it a
result — `hasResult`/`resultOrder` in `lib/showPrint.js` (owner's rule,
Sept 2026: judge 2 may place a horse judge 1 didn't, e.g. a Reserve from
one card only); the dashboard, public event page, results page and schedule
progress all use it, and score cells print "?" for the missing judge.

## Championship classes (schema-v43)

Champ & Reserve / Grand Champion classes (`classes.champ_feeder_ids` — a
jsonb list of feeder class ids; non-empty = championship. `champ_take`:
`top2` default | `top1`). Logic lives in `lib/championship.js`; the
coordinator page auto-fills. Rules:

- **Setup**: the class form shows a feeder picker whenever the class name
  matches /champ|supreme/i, pre-ticked from `suggestFeederIds()` (walks back
  through the same day's program to the previous championship; a /grand/i
  class collects the championship classes instead; a /supreme/i class
  collects the GRAND CHAMPION classes and defaults champ_take to `top1` —
  the grand champions compete for Supreme, winners only, and its 1st is
  labelled "Supreme" publicly). Staff confirm/adjust.
- **Auto-fill**: `fillChampionshipsFedBy(classId)` runs at every class
  completion site (start-next-class, Complete button, End event). Once ALL
  feeders are completed, qualifiers (1st & 2nd per feeder — both judges'
  placings count on two-judge classes, union; `top1` = winners only) are
  inserted into the championship's draw, deduped by back number. Manual
  adds are never touched; the "↻ Qualifiers" button re-syncs (also removing
  unscored no-longer-qualified horses) after result corrections.
- **Qualification-only**: championship classes are excluded from the online
  entry form and rejected server-side in `registrations/create`. Because
  they have NO entries until their feeders finish, "Close entries" never
  treats a championship as empty when any feeder (or, down the chain, any
  feeder's feeder) has entries — `closableEmptyClasses()` on the
  dashboard (owner's report, Sept 2026: Champ & Reserve / Grand / Supreme
  vanished from the printed draw after the hide-empty step). The Hidden
  classes section offers "🏆 Reactivate championships" for ones hidden
  before this rule.
- Public event + results pages label a championship's 1st/2nd as
  **Champion / Reserve**.
- Grand Champion eligibility (Champion+Reserve vs Champions only) is the
  per-class `champ_take` toggle — the committee hadn't confirmed which at
  build time; default `top2`.
- **Championship titles are PER JUDGE** (owner's rule, July 2026 — like all
  judging, the judges are never combined): each judge's 1st is a Champion
  and their 2nd a Reserve, so a two-judge class can have two Champions.
  `championshipTitles()` in `lib/championship.js` computes the sets (a
  horse that is one judge's Champion and the other's Reserve reads as
  Champion); used by the public event page, results page and dashboard.
  **Club high points**: Champion = 1 pt, Reserve = 0.5 pt per judge (a
  horse can collect 1 + 0.5 across the two judges); Grand Champion and
  Supreme earn nothing (titles only — owner's rule, Sept 2026).
  Implemented in `pushToHighPoints` — ordinary classes keep the
  `calcPoints` per-judge scale.

## Clinics (`events.event_type = "clinic"`)

Added so the same app can run clinics with a capacity-limited spot count
(e.g. "Rider spots" and "Fence sitting" as two separate classes/spot-types,
each with its own `capacity`) instead of a normal scored show.

- Coordinator UI hides Start/Complete/Pattern/scoring-mode/reorder controls
  for clinic classes; "+ Add class" becomes "+ Add spot type" (name/price/
  deposit/capacity only), "+ Participant" replaces "+ Entry". Back numbers:
  a horse already in the permanent registry keeps its REAL number (matched
  by name at approval and in the + Participant modal); unknown horses get a
  sequential placeholder.
- Public event page shows a registration-only view (no live scoring banner)
  with per-spot-type availability, "Sold out"/"Closed"/"Coming soon" states.
- **Close bookings per spot type (schema-v51)**: `classes.entries_closed`
  (owner's rule, Sept 2026 — rider spots have a limit and a deadline, fence
  sitting has neither, so the two close at different times). Toggled from a
  clinic spot type's ⋯ menu on the dashboard ("Close/Reopen bookings for
  this spot type", BOOKINGS CLOSED badge); the entry form and public clinic
  page treat a closed type like a full one ("Bookings closed"), the whole
  form reads "Bookings closed" rather than "Sold out" when every type is
  staff-closed, and `registrations/create` rejects entries into a closed
  type. The event-level "Close entries" still shuts everything at once.
- **No membership needed per spot type (schema-v59)**: `classes.
  membership_exempt` (owner's rule, Oct 2026 — fence sitting is open to
  everyone; rider spots keep the club's membership rule). Toggled from the
  spot type's ⋯ menu ("No membership needed for this spot type", green
  NO MEMBERSHIP NEEDED badge; the public clinic page says "no membership
  needed" on the spot line). When EVERY spot type in a booking is exempt,
  the entry form drops the membership warning / day-membership / join
  options (`chosenExemptOnly`) and `registrations/create` skips
  `membershipRequirement()` (basis recorded as `not_required`); a mixed
  booking (rider spot + fence sitting) still needs membership. Pre-v59
  databases apply the rule as before.
- Capacity is enforced server-side in `app/api/registrations/create/route.js`
  by counting non-scratched `entries` rows against `classes.capacity` —
  there's a small race window under simultaneous submissions right at the
  capacity limit, accepted as a reasonable tradeoff at clinic-sized capacities.
- **Pricing & deposits (schema-v47)**: each clinic spot type can carry its
  own price (`classes.fee_cents`, null = event `entry_fee_cents`) and an
  optional NON-REFUNDABLE deposit (`classes.deposit_cents`). When every
  selected spot type has a deposit and today is at least 2 weeks before the
  clinic (`lib/clinicPayments.js`), the entry form offers "pay deposit now,
  balance later": the first Square checkout charges deposits + any extras
  (`registrations.deposit_cents`; `total_cents` stays the full price), the
  webhook approves on the deposit amount, and the balance is a second
  checkout via `app/api/registrations/pay-balance` (link on the success
  page, in the booking email, and copyable from the staff Registrations
  page, which also shows owing/overdue badges, a "record paid outside
  Square" button, and a Balances-owing stat; revenue counts deposits only
  until balances are paid). Balances are DUE 2 weeks before the clinic
  (`balanceDueDate`; OVERDUE badge / "final reminder" email after that;
  no auto-cancel) but **online payment stays open while anything is
  owing** — `balancePaymentsOpen(event)` in `lib/clinicPayments.js` only
  shuts it for a cancelled event (owner's rule, Oct 2026: the pay link
  used to refuse after the due date, leaving staff unable to collect
  overdue money). `depositWindowOpen` now gates only the deposit OFFER on
  the entry form (no new deposit plans inside the last 2 weeks). **Part payments (schema-v50)**: the payer may send
  `amount_cents` to pay-balance (min `MIN_PART_PAYMENT_CENTS` = $10, max
  what's owing — the success page offers "pay part of it instead" when the
  status route reports `partial_allowed`); every Square balance payment,
  and every partial cash/transfer amount staff record, is appended to
  `registrations.balance_payments` (jsonb log {amount_cents, at, method,
  payment_id}), the owing figure counts down (`balanceOwingCents` in
  `lib/clinicPayments.js`), and `balance_paid_at` is set automatically
  when the log reaches the full balance. Each new checkout amount replaces
  the outstanding link (`balance_checkout_cents` records its amount for
  reuse); every balance order id ever issued is kept in
  `balance_order_ids` so the webhook still records money paid through a
  superseded link (an overpayment past settled is logged, not lost). All
  of it degrades to the v47 all-or-nothing behaviour on a pre-v50
  database. Signed-in members also see their balances in the `/account`
  portal: a "Balances owing" card (BalancesCard, fed by
  `app/api/account/registrations` — member session, registrations matched
  by the account email like every other account route) links each one to
  its registration's payment page. **Balance reminder emails
  (schema-v55)**: `app/api/_lib/balanceReminders.js` builds/sends the
  "balance owing" email (Resend; links to the success page's pay button;
  "overdue — contact the organiser" wording after the due date) and logs
  it to `registrations.balance_reminder_log` / `_last_at`. Staff send
  from the Registrations page ("✉ Email everyone owing now" / per-row "✉
  Send reminder" → `app/api/registrations/remind`, staff JWT); each row
  shows "Last reminder: …". **Automatic**: `events.balance_reminder_days`
  (e.g. [14,7,3], null = off; toggled per clinic on the same page) is
  honoured by `runAutoReminders()` via `app/api/reminders/run`, hit daily
  by the Vercel cron in `vercel.json` (22:00 UTC ≈ 8–9am AEST) with
  `Authorization: Bearer CRON_SECRET` — once per person per day at most.
  `CRON_SECRET` must be set in Vercel (health page shows it).
  **Withdrawn entries (schema-v65)**: `registrations.withdrawn_at` /
  `withdrawn_by` (owner's report, Oct 2026 — someone who paid the deposit
  and pulled out stayed BALANCE OVERDUE forever). The Registrations page's
  balance panel has "Withdrawn — keep deposit, write off balance" (confirm
  dialog; writes `registrations` directly) and "Undo withdrawal":
  `balanceOwingCents()` returns 0 for a withdrawn row, so reminders
  (manual + auto), the Balances-owing stat, the member portal card and
  the success page all treat it as nothing owing; `pay-balance` refuses
  the link; the badge reads "withdrawn · deposit kept". Money already
  received still counts as revenue. Removing the spot from the clinic
  stays the dashboard's Scratch/Delete, like after a refund.

## Online registration & payments

Exhibitors register via `/event/[id]/register` while an event is `open`.
Submission goes to `app/api/registrations/create`, which: validates the
event is open, capacity-checks every requested class, writes a `pending`
`registrations` row + `registration_entries`, and then either auto-approves
immediately (free entry) or creates a Square Payment Link and redirects to
checkout. `approveRegistration()` (`app/api/_lib/registrations.js`) is the
single place that turns `registration_entries` into real `entries` rows —
called from the webhook, the free-entry path, and the coordinator's manual
force-approve button. It assigns `draw_order` after the current max per
class, and auto-assigns sequential `back_number` for clinic entries that
came in with `back_number = null`. For SHOW entries with `back_number = null`
("This horse doesn't have a back number yet" on the entry form, schema-v33),
approval instead assigns a registry-aware number via `lockInNewHorseNumber()`:
`assignHorseNumber` (shared with the member portal) reuses the registry
number when the horse name matches an existing registry horse, else takes
the next available number AND inserts the horse into the `horses` registry
(permanent, per back-numbers-for-life; the unique index arbitrates races).
The assigned number is written back to `registration_entries` so the success
page and booking email show it. **One horse per class (owner's report, Nov 2026 — the same
horse ended up in a class twice):** a show class never gets the same back
number twice while it isn't scratched. `registrations/create` refuses a
back number already entered OR waiting in another person's PENDING
booking for that class (same email is let through — a retried checkout);
`approveRegistration` skips any entry whose back number is already in the
class and records it in `registrations.skipped_entries` (schema-v71,
shown on the Registrations page as "Not added — already in the class" so
staff refund or credit it); the dashboard's + Entry, Day entry, Edit entry
and the entry import all refuse/skip a duplicate; and a class card shows
"⚠ Entered twice: #094 …" when one slips in. No database unique index
(clinic placeholder numbers can coincide with registry numbers, and a
failed insert would strand a paid registration). It also sends the app booking confirmation
email via Resend after approval; Square remains responsible for the payment
receipt/invoice email.

Members signed in to the `/account` portal are recognised on the entry form
(it calls `/api/account/me`): name/email are filled in and collapsed to a
"Signed in" card (with a "Use different details" escape hatch), membership is
confirmed without typing, and current members never see the day-membership
offer or warning banner. During July the checkout also offers a **membership
renewal** for the season starting 1 August (`renewalOffer()` in
`app/api/_lib/memberships.js`, surfaced via `/api/account/me`): the member
picks a type (previous type pre-selected), the fee joins the same Square
checkout, and the server creates a normal `club_members` application (status
pending; details + people + horses copied from their latest membership)
sharing the registration's `square_order_id`. The webhook — and the
coordinator's force-approve button — mark that row paid alongside the
entries; committee approval then happens as usual. A renewal covering the
event's season satisfies the membership requirement (server-checked, like
day membership). Renewal money is NOT in `registrations.total_cents` — it
lives on the `club_members` row.

**Event eligibility** uses `hasMembershipForEvent(db, email, eventDate)`,
which matches an approved `club_members` row whose season is in
`activeSeasons(eventDate)` — the event's own season, PLUS (only at the July
boundary) the coming season. So a member who joined in July (recorded for
next season via `signupSeason()`) still counts at the last shows of the
outgoing season, an August event is covered only by a next-season
membership, and a mid-season event matches its own season only. (Uses the
event date, unlike `hasCurrentMembership`, which uses "now" for the no-event
"are you a member?" check on the membership page and `/api/memberships/check`
without an event id.)

Non-members (no portal sign-in) get **join at checkout**: alongside the day
membership, the entry form offers every active `membership_types` row ("Join
the club — annual membership", `annual_membership_type_id` in the create
route). It creates a normal pending `club_members` application (for
`signupSeason()`) sharing the Square order like a renewal; the member
completes their details in the portal after committee approval. **Joining
always covers entry to the event** and is mutually exclusive with the day
membership (`satisfiedByAnnual = Boolean(annualJoin)` server-side). At the
**last event of the season** the membership is for NEXT season and carries
over, but joining still covers that final event as a perk — the day
membership is waived, and the entry form's banner/labels switch to the "next
season, covers today too" wording via `annualIsNextSeason` (event season ≠
`signupSeason()`). The `club_members` row's season stays `signupSeason()`
regardless.

Show entries also collect **association registration numbers** for points
checking (schema-v35): per entry, structured {club, number} rows for the
horse and for the rider (AQHA/PHAA/AAA suggestions, free text allowed), each
with a "not registered with any association" opt-out. Required server-side
for shows (never clinics); horse rows auto-fill from `horse_registrations`
via the back-number lookup, staff see them on the coordinator Registrations
page, and `approveRegistration` copies new horse numbers into the registry
(insert-only — never overwrites staff data).

## Domain rules (from the AQHA Australia rule book, 2024 edition)

- Scored classes commonly use a 60–80 scale with 70 = average (e.g. boxing /
  working cow horse) or reining-style scoring from a base of 70 ("0 to
  infinity"), manoeuvres scored +3 to -3 in HALF-POINT increments. Score
  inputs must accept halves (step 0.5). A score of 0 = incomplete work.
  A judge's **DQ** is stored as `score`/`score2 = -1` (staff type "DQ" in any
  score box; `lib/showPrint.js` `isDq`/`scoreRank`/`scoreText`): it displays
  as DQ everywhere, always sorts below every real result, earns no points
  (excluded from the Club Points export and High Points push), and never
  qualifies for a championship. EXCEPTION (owner's rule, Oct 2026): in
  classes whose `hp_category` is **Beginner**, `pushToHighPoints` places a
  DQ LAST behind every real result (several DQs: draw order) and credits
  that placing's points on the leaderboard — e.g. 3 riders, one DQ = 3rd
  = 1 pt. Leaderboard only; the Club Points export still gives a DQ nothing.
- Many classes are placings-based; points are allocated per the rule book's
  point scale based on placing AND number of entries in the class — this is
  why the export includes an "Entries in Class" column. Current formula in
  `calcPoints()` (`app/coordinator/page.js`): `max(0, entries - placing)` —
  flagged in-code to verify against the current rule book before relying on it.
- Points go to approved bodies as "A" or "B" type points; dual-registered
  horses submit to each association separately.
- Pattern classes (trail, showmanship, horsemanship, western riding, reining)
  need patterns posted BEFORE the class — patterns should be visible on
  upcoming classes as soon as uploaded.
- Rail classes (western pleasure) have no pattern.
- Vocabulary: exhibitor (not "rider" in halter/showmanship), back number,
  draw order, scratch (SCR), go-rounds, ROM, high point.
- Full rule book text is at docs/aqha-rule-book-2024.txt — search it when implementing any scoring or points logic.

## Results export ("⇩ Export results", SheetJS, client-side)

Workbook sheets: **Event** (meta + export timestamp), **Results** (every class:
placing, back, horse, exhibitor, score(s), SCR rows, registrations string),
**Club Points** (one row per placing PER club registration, with calculated
points via `calcPoints()` — for two-judge classes, each judge's placings are
exported as independent rows since they are never combined). Championship
classes use the SAME rule as the High Points leaderboard (owner's decision,
Sept 2026: Champion = 1, Reserve = 0.5 per judge, Grand Champion and
Supreme = 0) so the
export and the leaderboard always agree. This is the sheet used to submit
points to each association.

## Official scoring export ("⇩ Official scoring")

`app/coordinator/exportGateSheets.js` replicates the secretary's manual
workbook (one colour-coded "gate sheet" per judge; modelled on
"HCQHA Spring Classic Nov 025.xlsx"): every class in program order with a
bold heading row, then placed rows (1/2/3, or CHAMP/RESERVE/SUPREME with
per-judge titles referencing the class the horse won through), columns for
horse no./name, association numbers, owner + owner member no., rider +
rider member no. (owner/rider numbers looked up from the `riders` registry
by name). Rows are fill-coloured by the horse's registrations: QH plain,
Appaloosa orange, Paint pink, dual Paint/QH blue, none recorded light blue —
legend in the title rows. Colour fills need `lib/vendor/xlsx-js-style.min.js`
(a vendored copy of the xlsx-js-style dist build + its `cpexcel.js`; the
standard SheetJS community build cannot write styles — do not "upgrade" it
away). `next.config.mjs` stubs Node built-ins (fs etc.) for that file.

## AQHA result form export ("⇩ AQHA result form")

The results laid out exactly as AQHA's **Approved Show Result Form** (owner's
example, Nov 2026 — "AQHA results Spring into the Saddle.xlsx"; this is the
file sent to AQHA). Dashboard button (Setup & data, shows only) opens
`app/coordinator/AqhaResultForm.js` in the modal: heading fields (type of
show as approved — free text, e.g. "‘2 x Ltd Judge + Trail’ Class Show";
affiliate; judge 1/2; location; date — pre-filled from the event and its
classes), a tick-list of the classes that have results (the site can't know
which classes AQHA approved, so staff tick them: Paint / Appaloosa / Other
Breed classes per `breedOfClass()` — now in `lib/classBreed.js` — start
unticked), a "who goes in the Owners name column" choice, and a yellow list
of horses with no rego number / people with no AQHA member number (blank on
the form until fixed in the Registry). Ticks + heading are remembered in
localStorage: `aqha-result-form:<event id>` per event, and
`aqha-result-form-defaults` (affiliate, names choice, class NAME → ticked)
as the starting point for the next show.

Layout lives in `lib/aqhaResultForm.js` (pure — no Supabase — so it can be
run in Node): title rows 1–6, then one 15-row block per class — "CLASS:"
name + class number; a three-row heading (Back Number | PLACING J1 |
PLACING J2 | HORSES NAME IN FULL | HORSE REGO NUMBER | OWNERS NAME | MEMBER
NUMBER | YOUTH, A/O NAME | YOUTH A/O NO. | OFFICE USE); the placed horses
in judge 1's order (`classFormRows` — `judgePlacings` per judge: placing
classes hold the place, scored classes are ranked by score, DQ prints
"DQ"); unused rows keep the form's printed 1–6 in the placing column up to
seven rows (more when more horses placed); then "ACTUAL ENTRIES IN CLASS"
(non-scratched entries). A one-judge show drops the J1 column and uses the
form's own PLACING column. **Names** follow the example: the person who
showed goes under OWNERS NAME with their AQHA member number and the Youth,
A/O columns stay blank (`names = "exhibitor"`); the other choice puts the
registry owner there and the exhibitor under Youth, A/O. Rego number =
the horse's AQHA number, else its Paint number ("PH 16792" as on the
example), else "<club> <number>" (`horseRego`). Member numbers come from
`app/coordinator/peopleNumbers.js` (`loadPeopleNumbers` — rider registry,
then membership records, then what was typed on this event's entries;
shared with the Official scoring export). Sheet2 mirrors the example's
second sheet: one checking line per horse + exhibitor. Fonts, borders,
fills, widths and row heights copy the example (written with the vendored
xlsx-js-style); `withPrintSetup()` then adds what that library can't write
— landscape, fit to one page wide, a page break every two classes — by
editing the sheet XML inside the finished file (returns the bytes untouched
if anything is unexpected).

## Conventions

- Records are treated as permanent by default: "End event" only flips status
  to completed; "Archive" only hides from the home page. Delete buttons DO
  exist (owner-requested: events, classes, entries) but always sit behind a
  confirm dialog that spells out what goes with them — never add a delete
  path without one, and never delete data as a side effect of another action.
- Client-side Supabase calls are the default for everything; only reach for
  an `app/api/` route when the action must run with elevated privileges
  (service-role key) or call a third-party API (Square).
- **Server-side reads must never be cached.** Next.js's Data Cache wraps
  every server `fetch()` — including the ones supabase-js makes — and a GET
  route handler that doesn't touch its Request (only `[params]`, even with
  `dynamic = "force-dynamic"`) gets the database's FIRST answer forever
  (owner's report, Oct 2026: a raffle ticket sold an hour earlier still
  showed as free, and `/status` never left "pending"). `adminClient()`
  therefore passes a `cache: "no-store"` fetch to supabase-js, and the
  raffle `/numbers` + `/status` routes also declare
  `fetchCache = "force-no-store"`. Any new server-side client must do the
  same; the staff Raffles page's "public page sees…" self-check is the
  canary.
- Mobile-first: coordinators score from a phone at the arena gate.
- pip-style draw counters exclude scratched entries everywhere, and are
  mode-aware for TBC draw classes (counting `called` rather than `score`).

## Roadmap

The original roadmap (point allocation, push notifications, pattern uploads,
proper forms instead of `prompt()`, registry bulk import, event schedule
page) has all shipped — see the relevant sections above. No open backlog
items are currently agreed with the owner; check with them for what's next
before starting speculative work.

## Fundraising raffles (schema-v56)

A **distinct service** on the same site (owner's request, Oct 2026) — not
tied to events. Tables `raffles` (name, description, prizes jsonb
[{title, detail}], ticket_price_cents, ticket_count default 100, status
draft|open|closed|drawn, draw_date free text, plus the fair-draw fields),
`raffle_orders` (buyer name/email/phone, numbers, total, status
pending|paid|cancelled|expired, method square|manual, Square ids),
`raffle_tickets` (one row per taken number, unique (raffle_id, number) —
the referee for two buyers picking the same number; status reserved|sold)
and `raffle_secrets` (service role only). Public read on `raffles`; orders
and tickets are staff-only (names/emails) — the public page gets taken
numbers via `app/api/raffle/[id]/numbers` (number + status ONLY). **Buyer
names never appear publicly** (owner's rule, Oct 2026): `draw_results`
stores prize + number only (the staff page resolves the winner's name from
`raffle_tickets`), the public winners list shows ticket numbers, and the
grid says "sold" rather than who. A buyer's own numbers are remembered in
their browser (`localStorage` `raffle-mine-<id>`, written by the success
page once paid) so the grid can mark them "yours ✓" on that device only.
The success page still greets the buyer by name — it's their own private
link. **Member accounts** (owner's request, Oct 2026): the raffle page calls
`/api/account/me` like the entry form — a signed-in member's name/email/
phone are pre-filled and collapsed to a "Signed in via the member portal"
card ("Use different details" to override) — and `/api/account/raffles`
(member session; `raffle_orders.buyer_email` ilike the account email,
paid + in-hold pending orders, grouped per raffle with the numbers, any
`draw_results` wins and a finish-payment link) marks those numbers
"yours ✓" on any device and feeds the portal's "🎟 My raffle tickets"
card (RafflesCard in `app/account/page.js`). Tickets attach by email
only — a member who types a different email at checkout is treated like
any other buyer.

- **Public**: `/raffle` (list) and `/raffle/[id]` — prizes at the top, a
  grid of every number (available / yours / sold / being paid for), name +
  email (+ phone) form, then `POST /api/raffle/[id]/order` → Square checkout
  (`createRaffleCheckout` in `app/api/_lib/raffles.js`, reference_id =
  order id) → `/raffle/[id]/success?order=` polls `/api/raffle/[id]/status`.
  Chosen numbers are **reserved for 15 minutes** (`RESERVATION_MINUTES`;
  `takenNumbers()` releases expired holds and marks their orders expired on
  every read). Max 20 numbers per order. Free raffles (price $0) settle
  immediately. The Square webhook's `handleRafflePayment` (checked after
  registrations/balances, before memberships) marks the order paid, the
  tickets sold, re-reserves the numbers if the hold had lapsed, and emails
  a receipt listing the numbers.
- **Staff** `/coordinator/raffles` ("🎟 Raffles" under People & money):
  create/edit (prizes in order, price, count, draw date), Open/Close/Reopen,
  copy the share link (for Facebook), live ticket board, orders list
  (Mark paid / Release for pending ones via `app/api/raffle/[id]/sell`),
  record cash/transfer sales (same route — tickets go straight to sold),
  Draw winners, Delete (confirm dialog; Square money is not refunded).
- **Fair draw** (`drawWinners()` in `raffles.js`, `app/api/raffle/[id]/draw`
  staff JWT): opening the raffle calls `{action:"commit"}` →
  `ensureRaffleSeed` stores a 32-byte random seed in `raffle_secrets` and
  publishes `raffles.seed_hash` (SHA-256) BEFORE any ticket sells. The draw
  generates a fresh `draw_salt`, and for prize k picks
  `sorted_sold[HMAC-SHA256(seed, "salt:k") mod remaining]` without
  replacement (sold tickets only, one win per ticket). Results, the
  revealed seed, salt and timestamp are stored on the raffle row and shown
  on the public page with a plain-English "how to check it" explainer.
  Drawing is one-shot — a second call returns the stored result.
- **Live ticket board (schema-v57)**: v56 forgot to add the raffle tables
  to the `supabase_realtime` publication (owner's report, Oct 2026 — a
  public tab showed a number free that the staff board showed sold).
  v57 adds them plus `raffles.tickets_changed_at`, which `touchRaffle()`
  (`raffles.js`) bumps on every reserve / sell / release / expiry; the
  public page (anon can read `raffles` but never the ticket rows) listens
  for changes to its raffle row and re-fetches `/numbers`. Both pages also
  poll while visible and refresh on visibilitychange / focus / pageshow
  (phone tabs in the background freeze their timers). The public page
  shows "Checking which numbers are still free…" until the first load and
  a red "Couldn't load which numbers are taken" notice (buying disabled)
  if `/numbers` fails — never a silent all-available grid. `/numbers` and
  `/status` send `Cache-Control: no-store` and the page cache-busts.

## Website fees (schema-v60)

The developer's fee for running the website, billed to the club MONTHLY
instead of being skimmed off each Square payment (owner's decision, Oct
2026 — the Square app fee hid Apple Pay on every checkout and could never
cover PayPal). Rates live in env: `WEBSITE_FEE_BPS` (e.g. 50 = 0.5% of
every online payment) and `WEBSITE_FEE_FLAT_CENTS` (e.g. 500 = $5 once per
person per event — it rides only the registration payment that carried
the event's one-off admin fee, `registrations.fees_cents > 0`, and is
capped at `events.admin_fee_cents`: the rule the old app fee used); the
old `SQUARE_APP_FEE_BPS` / `SQUARE_APP_FLAT_FEE_CENTS` names are read as
fallbacks so nothing had to change in Vercel. `app/api/_lib/websiteFees.js`:
`websiteFeeRates()`, `calcWebsiteFee()`, `recordWebsiteFee(db, line)`
(never throws and never blocks a settlement; a duplicate
`(provider, payment_id)` — webhook retry — or a missing table is skipped
and logged; no rates configured = nothing recorded). The shared
`settleCompletedPayment()` records ONE `website_fees` row per settled
online payment, Square and PayPal alike: kind `entry` (a registration's
first payment — "(deposit)" / "+ membership" noted when a deposit plan or
a renewal/join shared the checkout; one line, the whole amount),
`balance` (clinic balance payments, percentage only), `raffle` (ticket
orders — raffles carried the old app fee too) and `membership`
(stand-alone join/renewal checkouts). Cash / bank-transfer amounts staff
record by hand carry no fee, and force-approved registrations are NOT
recorded (staff add a line by hand). A provider refund from
`registrations/refund` adds a negative `refund` line (payment_id
`refund:<id>`; percentage on the refunded amount; the flat part is
credited only when the refund returns the whole registration, net of
credits already given). `website_fee_months` (month 'YYYY-MM' in Sydney
time → status open|billed|paid, billed_at/paid_at, note) tracks each
statement. Both tables: staff read/write (v48 viewers blocked), no anon
access, service role writes from settlement.

Staff page `/coordinator/fees` ("💵 Website fees" under People & money):
months down the left (`.hp-layout` reuse — chips on phones) with each
month's fee total + status; the selected month's statement (lines with
date / what / who / via / amount / fee, totals, percentage-vs-flat split,
payment counts per provider, "Amount due"); 🖨 Print (A4 print styles,
`.no-print`), ⇩ CSV, Mark as billed / Mark as paid / Reopen, an invoice
number/note field, "+ Add a line by hand" (date, what, who, via
square|paypal|manual, amount — minus for a credit — and a fee pre-filled
from the current percentage, editable; `added_by` = staff email) and
Remove (confirm dialog) for by-hand lines only. Rates come from
`/api/health` (`website_fee` key — the values, not secrets); the Health
page shows the rate in use and which env names it was read from (the old
SQUARE_APP_… names are fine to keep — Vercel can't rename a variable, so
nobody is asked to; owner, Oct 2026), and has the v60 probe.

## Refund policy page

Public `/refunds` (`app/refunds/page.js` + `RefundPolicy.js`, a client
component) carries the club's refund policy as approved on 21 Oct 2026
(owner's instruction: "add to website as is"; the source is the owner's
shared document "HCQHA Refund Policy"). Every change to that text changes
what people agree to at checkout, so edit it deliberately and keep it in
step with the document. The one moving part is the refund email address:
`site_settings` key `refund_email` (`{email}`), set by staff from the
Memberships page's "Refund requests email" card (`RefundEmailCard`); until
set, the page says the address is coming. Linked from: the entry form's
conditions tick box ("…and the refund policy", required — the fine print no
longer says "refunds require a vet certificate"), the membership form's
agreement tick box, a required tick box on the raffle order form
(`policyAccepted`), the booking confirmation email (`policyUrl`), the
registration success page's balance card and a footer link on the home
page. The policy promises two balance reminders in the 5 days after a
clinic's deposit deadline and a forfeit after that; today those are staff
actions (the Registrations page's "Send reminder" / scratch) — automatic
post-deadline reminders are a pending follow-up.

## Camping & yards (schema-v61)

Bookable extras for shows AND clinics (owner's request, Oct 2026): yards
priced per DAY, camping sites priced per night (owner's rule, Oct 2026:
"Yards are per day" — the manager defaults a Yard to per day and a Camping
item to per night, switching when the type changes unless it's one price),
or anything with one price for the whole event. `event_extras` (event_id,
name, kind yard|camping|other, unit day|night|event — a plain text column
with no check constraint, so `day` needed no migration; price_cents,
capacity — per day/night for dated items, null = unlimited —
first_night/last_night overriding the default run of dates (the v61 column
names stay and hold DAYS for per-day items),
description, active, sort_order; public read, staff write) and
`registration_extras` (registration_id cascade, extra_id — NO cascade, so
an item with bookings can't be deleted, staff switch it off instead;
quantity, nights jsonb ["YYYY-MM-DD"], amount_cents, notes; staff read
only — the public success page gets them through
`app/api/registrations/status` as `extras`). Shared helpers in
`lib/eventExtras.js`: `isDated(extra)` (unit day|night — booked for
particular dates, stored in `nights` either way), `unitNoun(extra, n)`
("day"/"nights"… for wording — never hard-code "night"), `EXTRA_UNITS`,
`extraNights(extra, event)` (first_night..last_night, defaulting to the day
BEFORE `starts_on` — arrival day, when horses go into yards — through
`ends_on`, max 14), `extraAmountCents` (price × quantity × dates for dated
items), `nightLabel` ("Fri 14 Nov"), `priceLabel`, `bookingSummary`.
`app/api/_lib/extras.js`
`bookedExtraCounts(db, eventId)` counts PAID registrations' bookings per
extra per night; `app/api/registrations/extras-status?event=` exposes
those numbers (never names) so the entry form can show what's left.

Flow: staff define items from the dashboard's "🏕 Camping & yards" button
(`app/coordinator/ExtrasManager.js` in the modal: add / edit / switch off /
delete, per-night defaults shown). The entry form's "🏕 Camping & yards"
section (shown whenever the event has active items) asks for the DATES
FIRST on dated items (toggle buttons with "n left" per night, capped by
what's left; ticking the first date books 1, unticking the last clears
it) and only then the quantity — "How many sites each night?" / "How many
yards each day?" with a hint that it is sites, not nights (owner's report,
Oct 2026: with a bare "How many" asked before the dates, every camper at a
clinic answered with the number of nights and paid for 2 sites) — plus an
optional note (horse names / vehicle). Quantities are written everywhere
with `quantityLabel()` ("2 sites", "1 yard": form summary, success page,
booking email, Square line names, staff pages). Staff fix a booking after
the fact from the Registrations page's expanded row ("Edit" on each
camping/yard line → `app/coordinator/ExtrasBookingEditor.js`: dates,
quantity, note, or Remove behind a confirm; writes `registration_extras`
directly with the staff login, recalculating `amount_cents` from the
item's price so the steward's list and the "n left" counts come right;
refunding money already paid stays a separate Refund-button step). The
money joins
`extrasCents` so it is charged up front even on a clinic deposit plan. A
booking may be extras-only (no classes — someone who already entered and
now needs a yard): the form allows it, `registrations/create` accepts
`extras` without `entries`, skips the membership rule for it, inserts
`registration_extras` after the entries, adds one Square line per item,
and the PayPal description says "camping & yards booking". Server-side
validation: item belongs to the event and is active, quantity 1–20,
nights within the allowed run, capacity per night (or total) against paid
bookings — the same small race window as clinic spots. Shown on the
success page, in the booking confirmation email (and an extras-only
booking gets "Your camping & yards booking is confirmed" wording), on the
public event page under "Register entries →" ("Camping & yards can be
booked with your entry: …"), and in the staff Registrations page's
expanded row. `/coordinator/extras?event=` (header link on Registrations,
"Who booked what" in the manager) is the printable night-by-night list
for the ground steward: paid bookings only, per item, per night, with
booked-of-capacity counts, names, notes and amounts. The refund policy
does not yet mention camping/yards (follow-up for the committee).

**Shared between events (schema-v62)**: `event_extras.pool` — the "Shared
with another event" name (owner's question, Oct 2026: two events on one
weekend at the same place sell the same physical yards). Items with the
same pool text on any events are ONE pool: `bookedExtraCounts()` counts
paid bookings per pool (by night) instead of per item, so capacity is
enforced across both events (staff give each item the same number);
`poolSharing()` → `extras-status` `shared` ({extraId: [other event
names]}, shown on the form as "Shared with Winter Show"); and
`bookingsForEmail()` → `app/api/registrations/extras-mine?event=&email=`
returns that email's paid bookings across the event's items and pools
(items, quantities, nights, which event — never names), which the entry
form fetches on email blur / member sign-in (`checkMyExtras`) and shows
as "✓ Already booked under this email … (booked with Winter Show)", with
"✓ have n" on the night buttons. The manager's "Shared with another
event" field is a DROPDOWN of the bookable items on every other ACTIVE
event (pre_open/open/closed/live, grouped per event, soonest first —
owner's request, Oct 2026: typing the name was error-prone): picking
one copies that item's shared name, or, when it has none yet, gives
BOTH items an auto name ("Yards · Winter Show") so they count as one
from then on; "Type a shared name…" keeps the free-text field (with a
datalist of names in use) as a fallback. On a pre-v62 database the
manager saves the item without the pool and says so; the printable list merges the other event's bookings
of the same pool, labelled "(Winter Show)". Pool text is matched exactly
after trimming — the datalist exists so staff pick the same spelling.

## Digital judge cards (schema-v63 stage 1, schema-v64 stage 2)

Judges score on their own phone/tablet instead of paper (owner's project,
Oct 2026; plan + the club's nine AQHA sheets live in the project folder
under judge-cards, and the sheets map to six card families: placings,
pattern +3/-3, pattern +1.5/-1.5, reining, cattle 60-80, sub-scores).
Owner's rules: all classes; devices like the gate link (never a staff
login); one card per judge, the OTHER judge's card is visible only after
this judge finishes (or the class closes); class changes appear live on the
card; results go live when the class closes; "Finish class" on the card
closes the class (the gate marshal's "Class finished" stays as the paper
fallback); judge-taps vs scribe is chosen PER EVENT; the judge can scroll
back through the day's finished classes. **Stage 1 (shipped)** = judge
links + offline page + placings/scores cards; stage 2 = pattern cards with
manoeuvre boxes + penalties; stage 3 = reining/cattle/sub-score cards;
stage 4 = printable scoresheets, dry-run mode.

- **Tables**: `judge_codes` (event_id, judge_name — matched to
  `classes.judge`/`judge2` trimmed + case-insensitive, code = long random
  token, revoked, last_seen_at; staff + service role only, NO anon) and
  `judge_cards` (id minted on the device so a re-send never duplicates;
  class_id, judge_slot 1|2 = which entries column, card_type
  placings|scores, status signed|unlocked, results jsonb [{entry_id,
  back_number, place, score, dq, note}], notes, entered_by (scribe),
  device_id, version, signed_at, received_at, unlocked_at/_by; unique
  (class_id, judge_slot); staff read/write, viewers blocked, in the realtime
  publication). `events.judge_entry_mode` 'judge' | 'scribe'.
- **Route** `app/api/judge` (service role, code-gated): `check`,
  `snapshot` (this judge's non-hidden classes with entries + their own
  cards, plus the other judge's card only where allowed), `submit` (validates
  the card against the class as it stands, upserts the card, writes that
  judge's column — DQ = -1, unplaced = null, horses with a result get
  `called` — flips a `score`/`tbc` class to `placing` when placings arrive
  (same as ImportResults), closes the class once every expected judge has
  signed, starts the next class like the gate does when the show is live,
  then `app/api/_lib/championships.js` `fillChampionshipsFedBy` (server
  twin of the dashboard's, insert-only)). A card on a COMPLETED class is
  refused (409, `locked`) unless staff set its status to `unlocked`; the
  same card id + version arriving twice returns `duplicate: true`.
- **Judge page** `app/event/[id]/judge?code=` (`lib/judgeStore.js`:
  IndexedDB kv with localStorage fallback, device id, `precacheShell`).
  Device copy first (snapshot/cards/queue), then the server; every tap is
  persisted; "Finish class" signs the card (version+1, signed_at, scores
  cards also carry derived placings) and queues it; `flush()` sends in
  order and stops on a dropped connection; a refused card shows "Not
  accepted" with Reopen. Sync triggers: online, visibilitychange, pageshow,
  25 s poll, anon realtime on classes/entries. Merge rule: a draft on the
  device wins; server `unlocked` reopens it; unknown server cards are
  adopted as sent. Reopen allowed while the class isn't completed or after
  an unlock. `public/sw.js` serves the judge page network-first with cache
  fallback and `/_next/static` + Google Fonts cache-first (cache
  `judge-shell-v1`); the page precaches its own document, chunks and
  pattern files after load. Patterns open in an iframe/img (same-origin
  subresource → served from cache offline).
- **Dashboard**: "⚖ Judge access" (Show day) lists the judge names on the
  event's classes, Create/Share/Show/New link per judge, the judge-taps /
  scribe radio; under each class "J1: sent ✓ / waiting for the judge's card
  / no judge link yet"; ⋯ menu "🔓 Unlock <judge>'s card". `loadClasses`
  also loads judge_cards + judge_codes (empty pre-v63) and the realtime
  channel listens to judge_cards. Health page has the v63 probe.
- **Stage 2 — pattern cards (schema-v64)**: `lib/judgeCards.js` holds the
  card families (`CARD_FAMILIES`: placings, scores, and the pattern cards
  `trail` 10 obstacles ±1½ penalties ½/1/3/5 tie-break = obstacles;
  `western_riding` 12 manoeuvres ±1½ penalties ½/1/3/5/10 tie-break =
  fewer penalties; `ranch_riding` 12 manoeuvres ±1½ penalties 1/3/5/10 +
  Off pattern (placed below everyone) + Zero score; `pattern3`
  Showmanship/Horsemanship/HSE 10 manoeuvres ±3 penalties 3/5/10 + Form &
  Effectiveness 0–5), `suggestCardType(cls)` (class name / program heading
  → family; else scoring_mode score → scores, other → placings),
  `cardTypeFor(cls)` (`classes.judge_card_type` null/'auto' = suggested),
  `layoutFor(cls, family, cardLayout)` (box names + tie-breaker order:
  the judge's own card layout wins, else `classes.judge_card_config`
  {boxes, tiebreak (0-based)}, else blank), `patternTotals` (70 + content
  [+ F&E] − penalties), `comparePattern` (score desc, off-pattern last,
  tie-breaker boxes / penalties, then the judge's ▲▼ `tie_rank`, then
  draw order). Per-horse marks are stored INSIDE `judge_cards.results`
  (`boxes: [{c, p: []}], fe, off_pattern, scored`); `judge_cards.layout`
  keeps the boxes as that card had them. The judge page renders
  `app/event/[id]/judge/PatternCard.js` (box set-up panel → shared via the
  `setup` action; horse list in draw order → one-horse sheet with content
  chips, penalty chips/tokens, F&E, DQ / Zero score / Off pattern, Done →
  next horse; placings list with ▲▼ on exact ties). `/api/judge submit`
  RECOMPUTES every pattern score from the boxes (never trusts the device's
  total), writes it to the judge's `score`/`score2` column, flips a
  non-`score` scoring_mode to `score` (the totals are 70-base scores), and
  copies the first card's box names onto the class if none are saved; it
  tolerates a pre-v64 database (re-selects without the new columns, saves
  the card without `layout`). Dashboard: class form "Judge's card" select
  (Auto shows what the name picks) + obstacle names textarea + tie-breaker
  numbers; ⋯ menu "📋 <judge>'s card" opens a read-only viewer (box grid
  for pattern cards) with an Unlock button. Stage 3 (reining / cattle /
  sub-score cards) and stage 4 still pending.

## Club credits (schema-v68)

Credit instead of a refund, spent on a later event (owner's request, Oct
2026 — a camper who over-booked wanted the difference kept on her
membership). A credit belongs to an EMAIL ADDRESS, the same
email-as-identity rule memberships use, so it follows the person across
seasons. `member_credits` ledger (email lower-case, amount_cents + given /
− used or taken back, kind credit|use|adjust, reason, event_id,
registration_id, created_by staff email or 'system'; staff read/write, v48
viewers blocked, NO anon access — the public only ever sees its own
through the server) and `registrations.credit_cents` (the credit a
registration applied). Maths in `lib/memberCredits.js`: balance = ledger
sum; **held** = `credit_cents` on PENDING registrations (an unpaid checkout
may still be paid, and lapses after 48 h); available = balance − held.
Server helpers `app/api/_lib/credits.js`: `creditStatus(db, email)` (ready
false on a pre-v68 database → nothing available), `grantCredit`,
`recordCreditUse(db, reg, eventName)` (one `use` row per registration —
unique partial index — so webhook retries can't spend it twice).

- **Giving**: the Registrations page's refund panel has "Keep as club
  credit instead" → `registrations/refund` with `credit: true`: no
  provider call; `grantCredit` first (a missing table stops it cleanly),
  then the refund is logged like a manual one with method `credit` /
  status `CREDITED` and `refunded_cents` goes up (so the Revenue page
  shows it as a refund line via "Club credit" and the running total caps
  further refunds). Staff can also give or take back credit by hand from
  a member's expanded row on the Memberships page (`CreditPanel.js`,
  writes `member_credits` directly; the row header shows a green "Credit
  $x" badge from `creditBalanceMap`).
- **Spending**: only a member signed in to the portal whose account email
  matches the entry's contact email. The entry form reads
  `/api/account/credits` (signed in: amount + history) or
  `/api/credits/check?email=` (not signed in: yes/no only → "sign in to
  use it"), shows a ticked "Use my club credit" box and the amount due
  less the credit; `registrations/create` takes `use_credit`, re-checks
  the session + email, applies `min(available, due now)` to the EVENT
  money only (never membership fees in the same checkout), writes
  `credit_cents`, and takes it off the charge — an ORDER-scope
  `FIXED_AMOUNT` discount on the Square order, the plain amount for
  PayPal; a fully covered checkout goes down the free path.
  `approveRegistration` spends it (`recordCreditUse`) right after
  claiming the registration; `settleCompletedPayment` expects
  `due − credit_cents` and, if the payment somehow covered the full
  amount, zeroes `credit_cents` so nobody pays twice. Shown on the
  success page, in the booking email ("Total / credit applied / paid"),
  on the staff Registrations row ("$x paid with club credit") and in the
  member portal's green "Club credit" card (`CreditsCard`). The Revenue
  page splits the credit part of a first payment under "Club credit" so
  provider totals match the cash. Balance payments, memberships and
  raffles can't use credit yet.

## Sponsors (schema-v69)

Sponsor logos and thank-yous on the public site, configured by staff
(owner's request, Oct 2026, from the club's sponsorship invitation letter —
tiers Platinum $1,000+, Gold, Silver, Bronze, Class/Ribbon, In-Kind; first
event "Get Your Ranch On", 22 Nov 2026). `sponsors` table: name, tier
(platinum|gold|silver|bronze|class|in_kind), logo_url, website_url, blurb,
sponsored_for ("Ribbons for the trail classes"), event_id (null = club-wide:
home page + every event), class_ids (jsonb list of sponsored class ids),
active, sort_order. Public read, staff write, v48 viewers blocked, service
role granted. Logos upload into the existing public `patterns` bucket under
`sponsors/…` (no new bucket). Shared rules in `lib/sponsors.js` (`TIERS`
with per-tier logo size, `sponsorsForEvent`, `classSponsors`,
`sponsoredByText`, `groupByTier`); displays in `app/components/Sponsors.js`:
`SponsorBoard` (tiered "Thank you to our sponsors" — Platinum biggest,
Class/Ribbon and In-Kind by name; a sponsor without a logo shows a name
pill), `TitleSponsorLine` ("Proudly presented by" under the event name for
Platinum), `ClassSponsorLine` ("🏅 Proudly sponsored by …" under a class).
Shown on: the home page (club-wide + sponsors of events still listed), the
public event page (header line, class cards, live banner's class label,
board at the bottom; clinics too), the schedule, and the printable program
(sponsor line under the class + a "Thank you to our sponsors" list after the
rules) and results. Staff page `/coordinator/sponsors` ("Sponsors" in the
StaffNav row): add/edit (name, tier buttons, logo upload or pasted link,
website, what they sponsor, blurb, event picker, class tick-list for that
event, show/hide), ▲▼ order within a tier, Hide/Show, Remove (confirm), and
a live preview of the board. Do not publish the president's phone/email on
the site unless asked.
