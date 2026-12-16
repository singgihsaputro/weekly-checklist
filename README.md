# Daily Routines

React + Express + SQLite (via libSQL), hosted on Cloudflare Workers. Runs off a
local file on your machine, off a hosted [Turso](https://turso.tech) database when
`TURSO_DATABASE_URL` is set.

A shared task list, a per-person record of twelve daily routines, and one
analytics page comparing the two. Readable by week or one day at a time. Sign in
with Google; two allowlisted accounts, no sign-up.

Beside it, a Telegram bot — the household assistant — keeps the family's
checklists by chat in plain Indonesian and sends a recap on the last evening of
every month. See [Telegram bot](#telegram-bot-the-household-assistant).

Installable: it ships a web manifest and iOS home-screen icons, so *Add to Home
Screen* gives it an app icon and a standalone window. There is deliberately **no
service worker** — the data lives in Turso, so offline would show an empty app,
and the cache invalidation would be real work for nothing.

## Local

```bash
npm install
npm run dev        # vite on :5173, api on :3001
npm test           # the API and the Telegram bot, against throwaway databases
```

## Production (single process, serves built frontend + API)

```bash
npm run build
npm start          # http://localhost:3001
```

Copy `.env.example` to `.env.local` and fill it in — the server reads that file
automatically. Values already in the environment win, so CI and Cloudflare override it.

| Variable | Why |
|---|---|
| `SESSION_SECRET` | signs the session cookie; changing it signs everyone out |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the Google OAuth web client. **Unset means sign-in always fails** |
| `OAUTH_REDIRECT_URI` | must match a URI registered on that client, exactly |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | hosted DB; without them it uses a local file |
| `APP_TZ` | day boundaries (default `Asia/Jakarta`) |
| `APP_URL` | the app's address, for links in the emails |
| `CRON_SECRET` | bearer token for `/api/cron/*`; unset closes them to everyone |
| `TELEGRAM_BOT_TOKEN` | the bot's token from @BotFather; unset means the bot is off |
| `TELEGRAM_WEBHOOK_SECRET` | any long random string; Telegram sends it with every update and anything without it is refused |
| `TELEGRAM_USERS` | who the bot serves and how it addresses them: `123456789:Pak Singgih,987654321:Bu Titis` |
| `PORT`, `DB_PATH` | local only — default 3001 and `./data.db` |

## Hosting

Two shapes work:

| Host | Works? | Why |
|---|---|---|
| Cloudflare Workers | yes — **the host** | serverless + Turso, no disk needed — see below |
| Vercel | yes — the previous host | being retired, see *Moving from Vercel* |
| VPS (DigitalOcean, Hetzner, Linode, EC2) | yes | full disk, see below |
| Render / Railway / Fly.io | yes | attach a persistent volume, point `DB_PATH` at it |
| Shared cPanel hosting | usually no | needs Node 18+ and a persistent process |

Serverless hosts have an ephemeral filesystem, so a SQLite **file** is lost on every deploy.
Set `TURSO_DATABASE_URL` and the data lives in Turso instead, and Cloudflare works fine.

Build and start commands are the same everywhere:

```bash
npm ci && npm run build     # build
npm start                   # start
```

Env vars: `PORT` (host usually sets it), `DB_PATH` (point at the persistent disk).

### Cloudflare Workers

`worker.js` runs the same express app on Workers, through `nodejs_compat` and
Cloudflare's `node:http` server support, and Workers Assets serves the built
frontend from `dist/`. `wrangler.jsonc` sends only `/api/*` to the code; every other
path is a static file, or `index.html` for the app's own routes. No disk, so the data
goes to Turso — on Workers the libSQL client picks its HTTP driver by itself.

1. Create the database — [install the CLI](https://docs.turso.tech/cli/installation), then:

   ```bash
   turso auth signup
   turso db create weekly-checklist
   turso db show weekly-checklist --url        # -> TURSO_DATABASE_URL
   turso db tokens create weekly-checklist     # -> TURSO_AUTH_TOKEN
   ```

   The tables create themselves on the first request. Moving from Vercel? Skip
   this and reuse the same two values: the data is already there.

2. In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**,
   and pick this repo. Build command `npm run build`, deploy command
   `npx wrangler deploy`. The Worker must be called `weekly-checklist`, the name in
   `wrangler.jsonc`. From then on every push to `main` deploys itself.
   (From a terminal instead: `npx wrangler login`, then `npm run deploy`.)

3. **Settings → Variables and Secrets**: add every variable from the table above as
   a *Secret* (`APP_TZ` is already in `wrangler.jsonc`), with
   `OAUTH_REDIRECT_URI=https://weekly-checklist.<subdomain>.workers.dev/api/auth/callback`
   and `APP_URL=https://weekly-checklist.<subdomain>.workers.dev`. `SESSION_SECRET`
   and the Google client are required — sign-in fails closed without them, which
   locks *everyone* out, not just strangers. `keep_vars` in `wrangler.jsonc` stops a
   deploy from wiping what was set in the dashboard.

4. Register that redirect URI on the Google client (below), then set up the bot
   (see *Telegram bot*).

To try the Worker before deploying, put the variables in `.dev.vars` (gitignored) and
run `npm run preview:cf`. It runs in workerd, the same runtime as production, so it
needs `TURSO_DATABASE_URL` too — a local file does not work there.

The free plan is plenty: 100,000 requests a day and 10 ms of CPU per request, and
time spent waiting on Turso, Telegram or Workers AI does not count towards the CPU.
The Telegram bot's AI comes from the `ai` binding in `wrangler.jsonc`, with
nothing to set up; see *Telegram bot → The AI* for what it costs.

Express is on version 5 for this. Express 4's JSON parser loads `iconv-lite` 0.4,
which crashes at startup on Workers; Express 5's does not. The one visible change is
the catch-all route, now written `/{*path}`.

### Moving from Vercel

`vercel.json` and `api/index.js` stay until Cloudflare is serving, so the app is
never down in between:

1. Deploy to Cloudflare as above with the **same** Turso database, `SESSION_SECRET`
   and Google client.
2. Add the `workers.dev` redirect URI to the Google client and sign in on the new
   address. Cookies belong to an address, so everyone signs in once there.
3. Point the bot at it: `npm run bot:setup -- https://weekly-checklist.<subdomain>.workers.dev`.
4. On each phone, remove the old home-screen icon and add the new address.
5. Delete the project on Vercel, then remove `vercel.json` and `api/index.js` here,
   and the `vercel.app` redirect URI from the Google client.

### The Google client

In the [Google Cloud Console](https://console.cloud.google.com/apis/credentials),
create an **OAuth client ID** of type *Web application* and register both redirect
URIs exactly:

```
https://weekly-checklist.<subdomain>.workers.dev/api/auth/callback
http://localhost:5173/api/auth/callback
```

The second one is for `npm run dev`, where vite serves the app on 5173 and
proxies `/api` to the server — coming back to 3001 would land on a port with no
app on it. Add `http://localhost:3001/api/auth/callback` too if you use
`npm start` locally.

On the consent screen, keep the app in *Testing* and add both addresses as test
users — that is a second gate in front of the allowlist, not a replacement for it.
Only `openid email` is requested, so Google hands back an address and nothing else.

Redeploys never touch the data — it lives in Turso, not in the build.

Every `/api` route except `/api/login` requires a session, so the URL alone gets a
stranger nothing but the login form.

### Render

1. New → Web Service → connect this repo.
2. Build command: `npm ci && npm run build`
3. Start command: `npm start`
4. Add a Disk: mount path `/data`, 1 GB.
5. Env: `NODE_ENV=production`, `DB_PATH=/data/data.db`.

`PORT` is injected by Render — don't set it.

### Fly.io

```bash
fly launch --no-deploy              # generates fly.toml + Dockerfile
fly volumes create data --size 1
```

In `fly.toml`:

```toml
[env]
  NODE_ENV = "production"
  DB_PATH  = "/data/data.db"
  PORT     = "3001"

[[mounts]]
  source      = "data"
  destination = "/data"

[http_service]
  internal_port = 3001
```

```bash
fly deploy
```

### Redeploying

Code updates are safe — the DB lives on the volume, not in the repo image.
`data.db*` is gitignored, so it never ships with the code.

## Deploy on a cheap VPS

Needs ~1 vCPU / 512MB. Node 18+.

```bash
git clone <repo> /opt/weekly-checklist && cd /opt/weekly-checklist
npm ci && npm run build
```

systemd unit `/etc/systemd/system/weekly-checklist.service`:

```ini
[Unit]
After=network.target

[Service]
WorkingDirectory=/opt/weekly-checklist
Environment=NODE_ENV=production PORT=3001
ExecStart=/usr/bin/node server.js
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
systemctl enable --now weekly-checklist
```

nginx site:

```nginx
server {
  server_name checklist.example.com;
  location / { proxy_pass http://127.0.0.1:3001; }
}
```

Then `certbot --nginx -d checklist.example.com` for TLS.

Backup = `cp data.db data.db.bak` (or `sqlite3 data.db ".backup out.db"` while running).

## Database

SQLite, reached through `@libsql/client` — a local file in dev, Turso in production.

`tasks` — shared by both accounts:

| column | meaning |
|---|---|
| `week` | Monday of the week, `YYYY-MM-DD` |
| `day`  | 0 = Monday … 6 = Sunday |
| `text` | task text (max 500 chars) |
| `done` | 0/1 |

`routine` — per account. **A row records how a routine went; no row means nothing
was recorded.** "Not recorded" is the absence of data, so a fresh day costs no
writes and clearing a mark deletes rather than updates.

| column | meaning |
|---|---|
| `email` | whose mark it is; you can only write your own |
| `date` | `YYYY-MM-DD` in `APP_TZ` |
| `item` | a key from `ROUTINES` in `server.js` |
| `level` | depends on the item's kind |

Primary key is `(email, date, item)`, so changing a level replaces the row instead
of adding one.

The twelve routines come in two kinds, listed in the order the day happens:

| kind | items | levels |
|---|---|---|
| `sholat` | the five wajib: Shubuh, Dhuhur, Ashar, Maghrib, Isya | `sholat` < `ontime` < `masjid` |
| `done` | the other twenty-one, sunnah prayers included | `done` |
| `haid` | Dalam haid | `haid` |

Twenty-six routines in all. **Only the five wajib prayers carry the three-level
scale.** The sunnah prayers — tahajud, dhuha, every qobliyah and badiyah — are
`done`, because on-time and in-the-masjid do not apply to them and folding them in
would distort the wajib statistics: the streak, the on-time rate and the
per-prayer chart all count five prayers a day, not sixteen.

`ROUTINES` is listed in the order the day happens, and that order is what the UI
renders — moving a line moves it on screen. Keys never change when a label does,
so renaming something keeps its history.

**Sholat Tahajud is `done`, not `sholat`.** It is sunnah and not prayed in
congregation, so the on-time/in-the-masjid scale does not apply, and folding it
into the five would distort the wajib statistics — the streak, the on-time rate
and the per-prayer chart all count five prayers a day.

### Haid

`levelsFor` returns an **empty** list for a kind that does not apply to someone,
and an empty list means the routine is neither shown nor writable. That is how
`masjid` stays Singgih's and `haid` stays Titis's — one rule, enforced on the
server, not two special cases in the UI.

Setting the flag writes **one** row, not nine. Whatever is not performed during
haid is then excused for that day, leaving both the numerator and the denominator
everywhere it appears.

| Excused (17) | Still counts (9) |
|---|---|
| Every prayer, wajib and sunnah · Puasa Sunnah · Baca Quran · Mengaji Petang | Mandi sebelum Shubuh · Mandi Pagi · Al-Matsurat · Olahraga · Makan real food · Stop heavy meal · Baca & menulis · Baca buku anak · Tidur sebelum jam 10 |

So the day scores out of **nine** rather than twenty-six, the rates for those
routines count 29 days instead of 30, and a haid day neither extends a streak nor
breaks it. They are not owed, so counting them as missed would be wrong.

Which routines are excused is marked per routine with `haidExcused`, not inferred
from the kind — it is a religious question, and a rule derived from the data model
would quietly get it wrong the next time a routine is added.

Any prayer marks already recorded for that day are **kept**, not deleted. Clearing
the flag brings them back.

The control follows the kind: a prayer gets a dropdown because it has a scale to
pick from, a habit gets a checkbox because it only has two states. Beside each row
a status icon shows where it stands — dashed ring for nothing recorded, clock for
late, filled check for on time or done, masjid for in the masjid. The icon only
reports; the dropdown or checkbox is what sets it. Shape carries the meaning as
much as colour, so a row still reads in greyscale. The catalogue
is served from `/api/me`, so the client never carries its own copy.
`masjid` is allowed **only for Singgih** — the roster says who may use which levels
for which kind, and `PUT /api/routines` enforces it, so the browser cannot talk its
way past it. The kinds do not share a scale either: a habit cannot be `masjid` and
a prayer cannot be `done`.

Both `ontime` and `masjid` count as on time in the stats; `masjid` is also counted
on its own.

### Migrations

Prayers used to live in their own `sholat` table, one row per prayer, and before
that without a `level` column at all. On boot the server adds the missing column
if needed, copies every row into `routine` as `sholat_<prayer>`, then renames the
old table to `sholat_pre_routines` — renamed rather than dropped, so the originals
are still there, and renamed rather than flagged, so the copy cannot run twice.

Swap to Postgres only if you outgrow it — 4 queries in `server.js` change, nothing else.

### Checklists (the Telegram bot)

Kept by `bot/store.js` in the same database, and created on boot like the rest.

| table | columns |
|---|---|
| `checklists` | `name`, `date` (`YYYY-MM-DD` in `APP_TZ`), `created_by` (how the bot addressed whoever wrote it), `created_at`, `updated_at` |
| `checklist_items` | `checklist_id`, `position`, `text`, `done` 0/1, `done_by`, `done_at`, `created_at`, `updated_at` |
| `bot_state` | `key` → `value`: each chat's current checklist (`last:<chat>`), and the months whose recap went out (`recap:YYYY-MM`) |
| `reminders` | `chat_id` (where it is sent: the chat it was made in), `text`, `time` (`HH:MM` in `APP_TZ`), `days` (weekday digits, 0 = Sunday, `0123456` = every day) or `date` for a one-off, `active`, `created_by`, `last_sent` (the local date it last went out) |
| `bot_updates` | the Telegram `update_id`s handled in the last week, so a redelivery runs once. A set rather than the highest number seen: after a quiet week Telegram restarts its numbering at a random point |

Deleting a checklist deletes its items in the same batch. Item numbers are not
stored: they are positions in the list as shown, so they close up after a delete.

## Auth

Google decides *who someone is*; the allowlist in `server.js` decides *who gets
in*. There are no passwords anywhere — not in the repo, not in the database, not
in an env var.

The flow is the authorization-code one, with `state` (CSRF), `nonce` (replay) and
PKCE `S256`, all carried in a short-lived signed cookie rather than server memory,
since serverless has none. On the way back the `id_token` is checked for issuer,
audience, expiry, matching nonce, `email_verified`, and finally membership of the
allowlist. Anything short of all of those redirects to `/?auth=denied`, with one
reason code for every failure so a stranger learns nothing from which.

The token is read without verifying its signature *because* it is fetched over TLS
directly from Google's token endpoint rather than passed through the browser —
Google documents this case. Move to JWKS verification if a token ever starts
arriving by another route.

The session itself is an HMAC-signed cookie — `HttpOnly`, `SameSite=Lax`, `Secure`
in production, ten-year `Max-Age`, so nobody gets signed out in practice. Signing
out clears it; rotating `SESSION_SECRET` invalidates every session at once.

## Not included

No sign-up, no refresh tokens (the session outlives them and nothing calls Google
again), no service worker, no drag-reorder, no per-person routine lists — both
accounts track the same twelve. Tasks are shared between both accounts by design; only sholat marks are
per-person.

## On a phone

The layout is built for a phone first: one column, tap targets sized for thumbs,
16px inputs so iOS does not zoom on focus, and the reveal-on-hover controls stay
visible where there is no hover. The charts keep a fixed `viewBox`, so their
gutters and type sizes are re-proportioned below 560px rather than scaled down
into illegibility.

### Add to Home Screen

On iPhone: open it in **Safari** → Share → *Add to Home Screen*. You get the app
icon, the name "Routines", and a standalone window with no browser chrome.
`display-mode: standalone` trims the cover and adds bottom safe-area padding.

The icons come from one source, `public/favicon.svg`, rasterised with
`rsvg-convert`:

```bash
rsvg-convert -w 180 -h 180 public/favicon.svg -o public/apple-touch-icon.png
```

`apple-touch-icon.png` is full-bleed and opaque, because iOS rounds and masks it
itself and renders transparency as black. The maskable manifest icon shrinks the
mark to 70% so it survives Android's circular crop.

One caveat worth knowing: signing in from a standalone iOS window sends you out
to Google and back, and older iOS versions hand that round trip to Safari
instead, leaving the session in the wrong place. If sign-in ever seems to "not
stick" in the installed app, sign in once from inside it rather than from Safari.

## Week view versus day view

Twelve routines times two people is twenty-four controls per day. Rendered seven
times over, the week view stopped being readable — so it is not rendered that way.
The week shows one progress ring and a score per person per day, and tapping either
opens that day. The day view is where the controls live. Entry happens one day at
a time; the week is for looking.

## Motion

`framer-motion` drives the view transition, the card stagger, task rows growing and
collapsing, the toggle pill, the progress rings and the counting hero numbers. It
costs about 48KB gzipped, which roughly doubles the bundle — a real price, paid
deliberately for the interaction feel.

Everything animated is also correct without animation: `useReducedMotion` is
honoured throughout, and the reduced-motion path sets final values directly rather
than animating faster.

Three.js was considered and rejected — a 3D renderer to animate a list of
dropdowns is the wrong tool. Tailwind was rejected too: the stylesheet already
works, and converting it would be churn with nothing visible at the end.

## Pull to refresh

Pull down at the top of the page to reload. A home-screen PWA has no browser
chrome and therefore no reload button, so without this the only way to see the
other person's marks was to kill the app.

`touchmove` is bound non-passively, because `preventDefault` is ignored on a
passive listener and the page would scroll out from under the gesture. It only
engages at `scrollY === 0` pulling downwards, applies resistance so it never feels
loose, and needs 64px before it fires. `overscroll-behavior-y: contain` keeps the
browser's own overscroll from competing.

## The 9pm report

**Paused.** The code is all here; nothing schedules it.

`GET /api/cron/daily-report` composes both days and emails them, authenticating
with `CRON_SECRET` as a bearer token — and if that variable is unset the endpoint
refuses everyone, the scheduler included, rather than falling open.

To resume it on Cloudflare, add `"0 14 * * *"` to `triggers.crons` in
`wrangler.jsonc`: `scheduled()` in `server.js` sends the email when that schedule
fires (`DAILY_REPORT_CRON`). Cron schedules are **UTC**, so 21:00 in Jakarta is
`0 14 * * *`. Any external scheduler can call the URL above with the bearer token instead.

Add `?dry=1` to render the report as JSON without sending it, and `?date=` to
build one for a past day. Both still need the bearer token.

`buildReport` is a pure function exported from `server.js`, so the wording is
tested without a database or an inbox.

### Why Brevo

Sending needs a verified sender, and verification normally means proving you own a
domain. This app has no domain, only a `workers.dev` subdomain. Brevo confirms a
**single address** with a code it emails you, which is the free path that needs no
DNS. Its API is plain HTTP, so there is no SMTP client to carry either.

Set `BREVO_API_KEY`, `REPORT_FROM` (the address you verified) and `REPORT_TO`
(comma separated).

The free plan is 300 emails a day. This sends two a night.

Two things to expect: a new Brevo account needs a one-time manual approval before
sending unlocks, and mail relayed *from* a gmail.com address does not satisfy
DMARC alignment, so the first one may be filtered — mark it as not spam once, or
add the sender to contacts, and it settles.

### Writing the email

Email clients run no JavaScript, so nothing in the message can be interactive.
What it does instead: a progress bar and five colour-coded prayer pills give the
day at a glance, and two buttons link back into the app for anything you actually
want to *do*.

It is built from tables and inline styles, because Gmail strips `<style>` blocks
and renders neither flexbox nor grid. Nothing depends on images loading — the logo
is decorative and the layout holds without it.

## Weekly notes

`WEEKLY_NOTES` in `server.js`, served from `/api/me` and shown above every week.
They are standing reminders rather than things to tick off — weekly targets or
open-ended intentions — so a daily checkbox would have been the wrong shape for
them, and a wrong shape is worse than no feature.

They are the same every week. Making them editable per week would mean another
table and another write path; it is a few lines when it is actually wanted.

## Telegram bot: the household assistant

*Asisten Rumah Tangga Pak Singgih* keeps the family's checklists in a Telegram
chat — each one a name, a date and its items — and sends a recap on the last
evening of every month. It answers in Indonesian and reads plain Indonesian
commands with the rules in `bot/parse.js`, so the same words always do the same
thing. What those rules cannot read goes to an AI on Cloudflare Workers AI (see
*The AI* below).

| To | Say |
|---|---|
| write a checklist | `catat Belanja Bulanan 20 Desember: beras 5 kg, minyak goreng, telur` — or the name and date on the first line and one item per line below it |
| see them | `daftar` · `lihat belanja bulanan` · `lihat besok` · `lihat desember` |
| tick, untick | `centang beras di belanja bulanan` · `centang 1, 3` · `batal centang telur` · or tap the item's button |
| add items | `tambah sabun, sampo ke belanja bulanan` |
| change | `ubah beras jadi beras 10 kg` · `ganti nama belanja bulanan jadi belanja akhir tahun` · `ubah tanggal belanja bulanan jadi 27 Desember` |
| remove | `hapus telur dari belanja bulanan` · `hapus yang sudah dicentang` · `hapus checklist belanja bulanan` (asks first) |
| find | `cari beras` — items and checklist names, in every month |
| recap | `rekap` · `rekap bulan lalu` · `rekap november 2026` |
| remind at a time | `jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu` · `jadwalkan setiap senin dan kamis jam 18.00 olahraga` · `jadwalkan besok jam 07.00 antar Nana les` · `jadwal` lists them · `hapus jadwal 2` (see *Reminders*) |
| help | `/start` or `bantuan` |
| or just say it | `ingetin beli kado ultah Byuna minggu depan` · `masih ada yang belum dibeli?` · `berapa total cicilan bulan ini?` (read by the AI) |

Dates: *hari ini, besok, lusa, kemarin*, a weekday (*senin* … *minggu*, the coming
one), *senin depan* (next week's), *minggu depan*, *20 Desember*, *20 des 2027*,
*20/12/2026*, *2026-12-20*, *tanggal 5*. A date given without its year, or without
its month, is the nearest one, so on 28 December *tanggal 5* is 5 January. No date
means today. Polite words around a command (*tolong … ya*) are fine.

How it reads what is meant:

- **The checklist you were just on.** Any reply showing a checklist makes it the
  chat's current one, so `centang 2`, `tambah sabun` and `hapus yang sudah
  dicentang` need no name.
- **Names repeat.** A *Belanja Bulanan* every month is normal; a name picks the one
  dated nearest today. Add a date (`lihat belanja bulanan 20 november`) or the
  number shown beside it (`lihat #12`) for another. A loose name that fits several
  different checklists gets buttons to pick from.
- **An item on its own** (`sudah beli tiket kereta`) is looked for in the current
  checklist first, then in all of them; several matches get buttons.
- **Items** split on new lines, semicolons and commas, but not the comma in
  `1,5 liter` or commas inside brackets: `rockstar (balet, renang)` is one item.
  A pasted line starting `[x]` or ✅ arrives ticked.
- **A line about the list.** In `catat ini utk anak kita,` (or `catat berikut …`)
  followed by `Kursus Nana:` and a numbered list, the first line only introduces
  the list: the heading under it is the name, and the list its items. A date in
  the first line still counts.
- **Same name, same date**: the items go into the checklist that is already there
  rather than a second copy.
- A tick records who made it, shown beside the item. Deleting a whole checklist
  always asks first.

### The AI

A message goes to the AI only when the rules above found nothing to do with it:
it matches no command (`ingetin beli kado ultah Byuna minggu depan`, `masih ada
yang belum dibeli?`), or it is a command whose checklist or item was not found
(`sudah transfer gajinya mbak rum`). Everything the rules can read stays as it
was: instant, and never sent to the AI. The AI (`bot/ai.js`) then does one of two
things.

- **It writes one of the bot's own commands**, which runs exactly as if it had
  been typed. The reply starts with *🤖 Saya artikan:* and the command, so a wrong
  reading shows at once. A delete it proposes asks first, with *Ya, jalankan* and
  *Batal*, because a deleted item cannot be brought back; *hapus checklist* already
  asks on its own. A command that again finds nothing is dropped.
- **It answers a question** from the checklists, in Indonesian. It is shown the
  chat's current checklist, every checklist from last month to next month and
  every unfinished one, with their items, up to about 14,000 characters. Rupiah
  written in items (`17.715.228`, `Rp 850rb`, `1,5 jt`) are added up by the code
  for each checklist (total, ticked, not ticked), and the AI is told to quote
  those sums rather than do the arithmetic itself. A bare number (`5 kg`, `2026`)
  is not money.

If the AI fails, gives no answer within 20 seconds, or answers with something
unusable, the bot replies as it would have without it.

**Model and cost.** `@cf/google/gemma-4-26b-a4b-it` (Gemma 4 26B), one of the two
models Cloudflare recommends for smaller tasks, available on the Workers Free
plan, with its thinking step switched off. It costs $0.10 per million input
tokens and $0.30 per million output tokens. A question with a few months of
checklists is about 2,000 to 5,000 tokens, which is 20 to 50 of the 10,000
Neurons Workers AI gives free each day: a few hundred AI messages a day at no
cost. When they run out, the Free plan refuses AI calls until 00:00 UTC (07:00
WIB); the bot says so, and typed commands keep working. On the Workers Paid
plan, use past the free Neurons is billed instead.

**Changing it.** Set `AI_MODEL` in the Worker's *Variables and Secrets* to another
Workers AI chat model, such as `@cf/zai-org/glm-4.7-flash`, or to `off` to turn
the AI off. The model has to support JSON output. Cloudflare retires older models
a few times a year; when the model in use is retired, AI calls fail, the bot falls
back to the rules, and the Worker's logs show `workers ai:` errors. Then set
`AI_MODEL` to a current one.

**Privacy.** The message and the checklists it is shown go to Workers AI, inside
Cloudflare, where the Worker already runs. Cloudflare's terms for Workers AI say
it keeps neither inputs nor outputs once the answer is sent, and does not train
models on them. The checklists themselves stay in Turso.

**Locally.** `npm run dev` runs under plain node, which has no Workers AI, so the
bot works without it. `npm run preview:cf` (wrangler) reaches the real Workers AI
through `wrangler login`, and uses the same daily allowance.

### Who it talks to

`TELEGRAM_USERS` lists the Telegram user IDs it serves and how it addresses each:
`123456789:Pak Singgih,987654321:Bu Titis`. Anyone else is told politely that it
only serves this family, along with their own Telegram ID — which is also how to
find the IDs for the list. Their messages and button taps change nothing.

It works in a family group too. There it answers only what is addressed to it — a
/command, a mention of its own @username anywhere in the message, or a reply to one
of its messages — and ignores the chat around it, without reading or storing it. A
mention of someone else (`@BuTitis ayo makan`) or another bot's command is not for it.

**Free text needs privacy mode off.** With BotFather's privacy mode on (the default),
Telegram sends a bot only its /commands and replies to its own messages; a plain
`@SingFamsAssistantBot catat …` was observed not to arrive, while `/daftar` did. To
have mentions reach it, in @BotFather send `/setprivacy`, pick the bot and choose
**Disable**, then remove the bot from the group and add it again (the setting only
applies to groups it joins afterwards). Making the bot an admin of the group works
too. Either way it is sent every message in the group and answers only the ones
above. The Worker's log has a line per group message it was sent —
`telegram group message …: for the bot` or `not for the bot` — so a message that
leaves no line never arrived.

**`/cek` when the bot seems deaf.** `/cek` (or `/cek@SingFamsAssistantBot`) makes the
bot say what it sees: the chat, who it takes the sender for (a stranger's ID, or an
anonymous admin, who writes as the group and so is nobody to it), whether it is an
admin of the group, whether privacy mode is on — read from Telegram itself — and
whether the AI is on, with the next step if something is wrong. It answers anyone, in
any chat, and is sent to the bot even with privacy mode on, which is why it can
explain why other messages do not arrive.

### Setting it up

1. In Telegram, message @BotFather: `/newbot`, choose a name, copy the token.
2. Make up a webhook secret, for example `openssl rand -hex 32`.
3. Add `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` and `TELEGRAM_USERS` to the
   Worker's secrets, and to `.env.local` for running it locally.
4. With the same token and secret in `.env.local` (or the shell), run
   `npm run bot:setup -- https://weekly-checklist.<subdomain>.workers.dev`. It
   registers the webhook with its secret and fills in the bot's command menu.
5. Open the bot and press Start. If it answers that it only serves the family, put
   the ID it shows into `TELEGRAM_USERS` and try again.

Locally there is no public address for Telegram to call, so run `npm run bot:poll`
beside `npm run dev`: it fetches updates itself and posts them to the local
webhook. That takes the webhook away from the deployed app while it runs;
`npm run bot:setup` gives it back.

### The webhook

`POST /api/telegram/webhook`. Telegram does not sign updates, so the webhook is
registered with a secret that Telegram returns in `X-Telegram-Bot-Api-Secret-Token`,
compared in constant time; with no secret or token configured every call is
refused. Once the secret matches the route always answers 200, because an error
answered with 500 makes Telegram deliver the same update again and again. A
redelivery is recognised by its `update_id`, so a slow answer never ticks
something twice. If handling fails, the person gets an apology rather than silence.

### Reminders

`/jadwalkan setiap jam 05.30 buat teh hijau dan air cuka lemon madu` saves a
reminder, and at 05.30 every day the bot sends it to the chat it was made in:

> ⏰ **Pengingat · 05.30**
> Buat teh hijau dan air cuka lemon madu
> *setiap hari · dijadwalkan Pak Singgih*  `[✅ Sudah]`

Tapping *Sudah* turns the message into a record of who did it. Made in a private
chat, only that person gets it; made in the family group, the group does.

A message is *the time*, *when it repeats* and *what*, in any order:

| when | write | days |
|---|---|---|
| every day | `setiap jam 05.30 …` · `setiap hari jam 5 …` · `… setiap pagi jam 5` | all |
| weekdays | `setiap senin dan kamis jam 18.00 …` · `tiap jumat jam 11.30 …` | those |
| working days, weekend | `setiap hari kerja jam 07.00 …` · `setiap akhir pekan jam 8 …` | Mon–Fri, Sat–Sun |
| once | `besok jam 07.00 …` · `tanggal 20 desember jam 10 …` · `hari ini jam 21.00 …` | that date, then it is done |

Times are `jam 5`, `jam 05.30`, `pukul 05:30` or a bare `05.30`; *pagi*, *siang*,
*sore* and *malam* after the hour move it to the right half of the day (`jam 5 sore`
is 17.00, `jam 7 malam` 19.00). `setiap minggu` is asked about, since it could mean
every week or every Sunday: write `setiap hari minggu`. The AI also writes these for
free sentences (`ingetin tiap pagi jam setengah enam minum vitamin`). A reminder for
a day without a time (`ingetin beli kado minggu depan`) is still a checklist.

`jadwal` lists the chat's reminders with their numbers (`#4`), and `hapus jadwal 4`
or `hapus jadwal teh hijau` removes one. A chat only sees and removes its own, there
are at most 30 per chat, and the same reminder twice is one. A slot of today that has
already passed is not sent late: the first one is the next. If the AI proposes
deleting a reminder, it asks first.

**How it is sent.** The cron `* * * * *` (every minute; see `wrangler.jsonc`) calls
`scheduled()`, which asks the database for the reminders whose time has come and
that have not gone out today, and sends them. Each is claimed with one `UPDATE` on
`last_sent` before it is sent, so two overlapping runs never send twice, and a send
that fails gives the claim back, so the next minute tries again. A reminder goes out
up to 45 minutes late (the scheduler was late); past that its slot is skipped, never
sent hours afterwards. A minute with nothing due costs one small read.

Workers Free allows this, from Cloudflare's limits page: cron triggers as often as
every minute, 5 cron triggers per account (this Worker uses 2, so count any others
on the account), 10 ms of CPU per cron run, and about 1,440 runs a day against the
100,000 requests. Waiting for Turso or Telegram is not CPU. To stay under 10 ms the
every-minute run creates only the bot's tables (in a single request) and then makes
one query; if the logs ever show *Exceeded CPU Limit* on it, the Workers Paid plan
has 30 seconds.

`GET /api/cron/reminders` does the same for any other scheduler, with `CRON_SECRET`
as a bearer token: `?dry=1` lists what would go out without sending, and
`?at=2026-12-17T05:30` pretends it is that local date and time. After deploying,
`npm run bot:setup` adds `/jadwal` and `/jadwalkan` to the bot's command menu;
typing them works without it.

### The month-end recap

The cron `0 13 28-31 * *` (20:00 in Jakarta, from the 28th to the 31st) calls
`scheduled()`, which sends only when tomorrow is the 1st — once a month, whatever
the month's length — and records the month in `bot_state`, so a retry never sends
it twice. Each person in `TELEGRAM_USERS` gets it, addressed by name: the month's
totals, the checklists finished, the ones still open with what is left on them,
anything written on more than one checklist, and what is already planned for next
month. `rekap` in the chat shows the same thing any time.

`GET /api/cron/monthly-recap` does the same for any other scheduler, with
`CRON_SECRET` as a bearer token: `?dry=1` renders without sending, `?month=2026-11`
picks a month, `?date=` pretends it is another day, `?force=1` sends again.
Telegram only lets a bot message someone who has pressed Start; if one person
cannot be reached, the others still get theirs.
