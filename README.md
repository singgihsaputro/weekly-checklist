# Daily Routines

React + Express + SQLite (via libSQL). Runs off a local file on your machine,
off a hosted [Turso](https://turso.tech) database when `TURSO_DATABASE_URL` is set.

A shared task list, a per-person record of twelve daily routines, and one
analytics page comparing the two. Readable by week or one day at a time. Sign in
with Google; two allowlisted accounts, no sign-up.

Installable: it ships a web manifest and iOS home-screen icons, so *Add to Home
Screen* gives it an app icon and a standalone window. There is deliberately **no
service worker** — the data lives in Turso, so offline would show an empty app,
and the cache invalidation would be real work for nothing.

## Local

```bash
npm install
npm run dev        # vite on :5173, api on :3001
npm test           # API smoke test, with Google and Telegram stubbed locally
```

## Production (single process, serves built frontend + API)

```bash
npm run build
npm start          # http://localhost:3001
```

Copy `.env.example` to `.env.local` and fill it in — the server reads that file
automatically. Values already in the environment win, so CI and Vercel override it.

| Variable | Why |
|---|---|
| `SESSION_SECRET` | signs the session cookie; changing it signs everyone out |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the Google OAuth web client. **Unset means sign-in always fails** |
| `OAUTH_REDIRECT_URI` | must match a URI registered on that client, exactly |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | hosted DB; without them it uses a local file |
| `APP_TZ` | day boundaries (default `Asia/Jakarta`) |
| `PORT`, `DB_PATH` | local only — default 3001 and `./data.db` |

## Hosting

Two shapes work:

| Host | Works? | Why |
|---|---|---|
| Vercel | yes | serverless + Turso, no disk needed — see below |
| VPS (DigitalOcean, Hetzner, Linode, EC2) | yes | full disk, see below |
| Render / Railway / Fly.io | yes | attach a persistent volume, point `DB_PATH` at it |
| Shared cPanel hosting | usually no | needs Node 18+ and a persistent process |

Serverless hosts have an ephemeral filesystem, so a SQLite **file** is lost on every deploy.
Set `TURSO_DATABASE_URL` and the data lives in Turso instead, and Vercel works fine.

Build and start commands are the same everywhere:

```bash
npm ci && npm run build     # build
npm start                   # start
```

Env vars: `PORT` (host usually sets it), `DB_PATH` (point at the persistent disk).

### Vercel

The frontend is served from the CDN; `api/index.js` runs the express app as one serverless
function (`vercel.json` routes every `/api/*` request to it). No disk, so the data goes to Turso.

1. Create the database — [install the CLI](https://docs.turso.tech/cli/installation), then:

   ```bash
   turso auth signup
   turso db create weekly-checklist
   turso db show weekly-checklist --url        # -> TURSO_DATABASE_URL
   turso db tokens create weekly-checklist     # -> TURSO_AUTH_TOKEN
   ```

   The `tasks` table creates itself on the first request.

2. On [vercel.com/new](https://vercel.com/new), import this repo. The Vite preset is detected;
   leave the build settings alone.

3. Add every variable from the table above (Settings → Environment Variables), then
   deploy. `SESSION_SECRET` and the Google client are required — sign-in fails
   closed without them, which locks *everyone* out, not just strangers.

### The Google client

In the [Google Cloud Console](https://console.cloud.google.com/apis/credentials),
create an **OAuth client ID** of type *Web application* and register both redirect
URIs exactly:

```
https://<your-app>.vercel.app/api/auth/callback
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

`notes` — Telegram notes:

| column | meaning |
|---|---|
| `email` | author's app account |
| `text` | note text, maximum 3500 characters at the bot boundary |
| `shared` | 0 = private to the author, 1 = visible to both accounts |
| `created_at` | ISO timestamp in UTC |
| `telegram_update_id` | unique Telegram update that created it, making saves idempotent |

`telegram_updates` records processed webhook update ids, so a Telegram redelivery
is acknowledged once rather than answered twice.

### Migrations

Prayers used to live in their own `sholat` table, one row per prayer, and before
that without a `level` column at all. On boot the server adds the missing column
if needed, copies every row into `routine` as `sholat_<prayer>`, then renames the
old table to `sholat_pre_routines` — renamed rather than dropped, so the originals
are still there, and renamed rather than flagged, so the copy cannot run twice.

Swap to Postgres only if you outgrow it — 4 queries in `server.js` change, nothing else.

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

`GET /api/cron/daily-report` composes both days and emails them. Vercel's
scheduler calls it, authenticating with `CRON_SECRET` as a bearer token — and if
that variable is unset the endpoint refuses everyone, the scheduler included,
rather than falling open.

Vercel cron schedules are **UTC**, so 21:00 in Jakarta is `0 14 * * *`. On the
Hobby plan a cron fires approximately rather than to the minute; if you need it
exactly at nine, point an external scheduler at the same URL with the same bearer
token.

Add `?dry=1` to render the report as JSON without sending it, and `?date=` to
build one for a past day. Both still need the bearer token.

`buildReport` is a pure function exported from `server.js`, so the wording is
tested without a database or an inbox.

### Why Brevo

Sending needs a verified sender, and verification normally means proving you own a
domain. This app has no domain, only a `vercel.app` subdomain. Brevo confirms a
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

## Telegram notes bot

The app can also receive notes through a Telegram bot. Telegram is the interface —
there is deliberately no browser notes UI yet — while the notes live in the same
Turso/SQLite database as the checklist.

A plain message saves a private note. Commands are Indonesian-first, with the
usual English aliases also accepted:

| Telegram input | What it does |
|---|---|
| any plain text | saves it as a private note |
| `/catat <teks>` or `/note <teks>` | saves a private note |
| `/bagikan <teks>` or `/share <teks>` | saves a shared note |
| `/catatan [jumlah]` or `/notes [n]` | lists recent visible notes, default 10, maximum 15 |
| `/cari <kata>` or `/find <word>` | searches visible notes |
| `/lihat <id>` or `/get <id>` | shows one complete note |
| `/hapus <id>` or `/delete <id>` | deletes one of your own notes |
| `/whoami` | shows the Telegram user id and linked account |
| `/bantuan` or `/help` | shows the command help |

A private note is visible only to its author. A shared note is visible to both
linked accounts, but only its author can delete it. Search is a simple
case-insensitive substring search, not AI semantic search, so it has no extra
AI cost. The bot answers in private chats only.

### Setting up Telegram

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot`, and
   copy the token it gives you. Treat that token like a password.

2. Generate a webhook secret — `openssl rand -hex 32` is fine — then set these
   environment variables in Vercel:

   | Variable | Why |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | BotFather's token |
   | `TELEGRAM_WEBHOOK_SECRET` | proves webhook posts really came from Telegram |
   | `TELEGRAM_USERS` | numeric Telegram ids mapped to the two Google account emails; empty on the first deploy |

   `TELEGRAM_USERS` looks like this, with no spaces required:

   ```
   123456789:singgih.rochmad@gmail.com,987654321:titis.ekaaprilia@gmail.com
   ```

3. Deploy once with `TELEGRAM_USERS` empty, then register the webhook. Replace
   the bracketed secrets and, if needed, the app URL:

   ```bash
   curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
     --data-urlencode "url=https://weekly-checklist-xnk2.vercel.app/api/telegram/webhook" \
     --data-urlencode "secret_token=<WEBHOOK_SECRET>" \
     --data-urlencode 'allowed_updates=["message"]' \
     -d drop_pending_updates=true
   ```

   Telegram documents the secret header in
   [`setWebhook`](https://core.telegram.org/bots/api/methods/setwebhook); the
   server rejects posts without it. Use `getWebhookInfo` against the same bot
   API if you need to check the registration.

4. Each person opens a private chat with the bot and sends `/whoami`. Before an
   account is linked, the bot answers only with that person's numeric Telegram
   user id. Put those ids in `TELEGRAM_USERS`, redeploy, and the bot is ready.

The Telegram Bot API itself is free, including proactive bot messages after a
user has started the bot. This usage is also far below the current Vercel Hobby
and Turso free-tier limits.

Redelivery is expected in webhook systems. The server records processed Telegram
`update_id`s, and note rows also carry the update id, so a repeated webhook can
neither duplicate a note nor repeat its confirmation.

## Weekly notes

`WEEKLY_NOTES` in `server.js`, served from `/api/me` and shown above every week.
They are standing reminders rather than things to tick off — weekly targets or
open-ended intentions — so a daily checkbox would have been the wrong shape for
them, and a wrong shape is worse than no feature.

They are the same every week. Making them editable per week would mean another
table and another write path; it is a few lines when it is actually wanted.
