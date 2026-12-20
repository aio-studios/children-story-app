# External Services Register

**Last updated:** 2026-12-19 19:59

Every third-party account Storykins depends on: what it does, where its credentials live, what it
costs, what breaks when it fails, and when it needs renewing.

Kept because the failure modes here are mostly *silent* — an expired key or a paused project doesn't
crash the build, it just stops working for users at some later date with no warning.

> **No secrets in this file.** It records *where* each credential lives, never the value. Anything
> marked "secret" below must never be pasted into chat, a commit, or a `NEXT_PUBLIC_*` variable.

## Renewal & expiry calendar

| Due | What | Action |
|---|---|---|
| Rolling, every 90 days idle | **Brevo switches an SMTP key off** if it hasn't sent an email in 90 days ([Brevo help](https://help.brevo.com/hc/en-us/articles/7959631848850)) | **This already bit us** (found 2026-12-19): the live key last sent on 2026-09-05, so live sign-in failed with "We couldn't send that code" (Supabase auth log: `535 5.7.8 Authentication failed`). Brevo emails a warning 7 days before and on the day. Fix: Brevo → Settings → SMTP & API → tick the key → Activate. Prevent: send yourself a live sign-in code at least every 90 days until real sign-ins do it. |
| **2027-08-16** | **Brevo SMTP key expires** | Generate a new key in Brevo → update it in Supabase's SMTP settings. **Nothing warns you.** When it lapses, magic-link emails stop sending: existing sessions keep working, so the app looks healthy while no one new can sign in. |
| Rolling, every 7 days idle | Supabase project auto-pause (Free tier) | Automated **only for deployed code** — the daily cron in [vercel.json](../vercel.json) pings the DB, but Vercel crons run on deployments, so a feature branch that is never pushed keeps nothing alive. **This already bit us once** (2026-09-04): the project stopped resolving in DNS entirely — not just refusing connections — which looks alarmingly like a deleted project. `dig` returns NXDOMAIN, identical to a non-existent project ref. Restore from the dashboard. |
| Rolling, every 30 days idle | Upstash deletes an unused free database | Automated since 2026-12-19: the daily cron also writes to it. Upstash emails a warning at about 15 and 22 days. **This already bit us once** (found 2026-12-19): live ran with no story limit and refused every new cover, with nothing to warn us. Check: Vercel → Storage should say "Available", not "Uninstalled". Fix: disconnect the dead one, create a new free one for Production + Preview, then redeploy. |

## Accounts

| Service | Used for | Credentials live in | Cost today |
|---|---|---|---|
| **Anthropic (Claude API)** | Story + beat generation (Haiku) | `ANTHROPIC_API_KEY` — `.env.local` + Vercel | Pay per token |
| **Google AI Studio (Gemini 2.5 Flash Image)** | Optional story cover art (#38) | `GOOGLE_GENERATIVE_AI_API_KEY` — `.env.local` + Vercel | ~$0.04/image, opt-in |
| **Vercel** | Hosting, API routes, cron, Web Analytics, Speed Insights | Vercel account (GitHub login) | Free tier |
| **Vercel Blob (live)** | Generated cover image storage | `BLOB_READ_WRITE_TOKEN` — **Vercel only** since #111 | 5GB included; **cuts off access rather than billing overage** |
| **Vercel Blob (dev)** | Cover pictures made on a laptop + every test fixture (#111, 2026-10-12). Store `storykins-dev`, **public** access (must match live: the app shows covers by URL, and a private store refuses public uploads) | `BLOB_READ_WRITE_TOKEN` in `.env.local` only. In Vercel it's connected to the project for **Development only** with a `DEV` prefix, so it can never reach the live site. The live token is kept as a commented-out line | 5GB included |
| **Upstash Redis** (via Vercel Marketplace) | Rate limiting (#39): per account when signed in, per IP for guests, plus a per-connection ceiling. Keep the limiter's `analytics` off: it stores IP addresses for good. Database `storykins-live-ratelimit` (since 2026-12-19; the first one was archived for inactivity) | `KV_REST_API_URL` / `KV_REST_API_TOKEN` (+ `KV_URL`, `REDIS_URL`, read-only token) — injected by the integration, **Production + Preview only**. A laptop doesn't need it: `npm run dev` counts in memory (#112). The `KV_*` values in `.env.local` point at the archived database and only matter to `next start`, where new covers are refused | Free tier: 1 database per account |
| **Supabase (live)** | Postgres + auth (#92). Project `xbmhlczhufgbumukcdvu` | `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` — **Vercel only** since #105; public by design. DB password + service-role key: **password manager only, never in the repo** | Free: 500MB DB / 1GB storage / 50k MAU |
| **Supabase (dev)** | Local development + all `scripts/verify-*` gates (#105, 2026-10-05). Project `hidletuqkfepajjrhjvm` (`storykins-dev`). Same migrations as live and its own copy of the email templates; test user `librarytest@example.com` | `.env.local`. Live keys are kept as commented-out lines there for reference. DB password: password manager only | Free (2nd of 2 free projects). Kept awake by the daily cron on live, using `DEV_SUPABASE_*` in Vercel (Production) |
| **Brevo** | SMTP for Supabase auth emails | SMTP login + key — **Supabase dashboard only** (Project Settings → Authentication → SMTP). Secret. **Two keys:** one per Supabase project (dev has its own `storykins-dev` key, so it can be revoked alone). Both share the 300/day limit. Templates: [supabase/email-templates/](../supabase/email-templates/). Username is the `…@smtp-brevo.com` login, *not* the sender address. | Free: 300 emails/day |
| **GitHub** (`aio-studios`) | Repo, issues, [roadmap board](https://github.com/orgs/aio-studios/projects/1) | GitHub account | Free |
| *(self-generated)* | `CRON_SECRET` — authenticates Vercel's cron calls to `/api/cron/supabase-ping` | Vercel env vars (production + preview) only; deliberately **not** in `.env.local` so the route stays open locally | — |

## Dependency chain

What actually breaks what. Read top-down: a failure cascades to everything indented under it.

```
GitHub (aio-studios)
└── Vercel  ── deploys from main; loses CI/CD if the repo link breaks
    ├── Vercel Blob ........... cover images 404 → reader falls back to story-only
    ├── Upstash Redis ......... rate limiting; story gen FAILS OPEN, image gen FAILS CLOSED (#47)
    ├── Anthropic API ......... story generation dies — the one hard dependency with no fallback
    ├── Google AI Studio ...... cover art dies; degrades gracefully to no illustration
    └── Cron (CRON_SECRET) .... keep-alive stops → Supabase pauses after 7 idle days, Upstash deleted after ~30

Supabase (auth + Postgres)
├── Brevo SMTP ............... NEW sign-ins die; existing sessions unaffected (silent failure)
└── RLS policies ............. the only thing protecting user data — the publishable key is public
```

## Deliberate configuration choices

Things that look like mistakes to whoever finds them next, but aren't.

- **Brevo's "Authorised IPs" restriction is switched OFF** (2026-08-16). With it on, Brevo rejected
  every Supabase send with `525 5.7.1 Unauthorized IP address`. Supabase sends from a rotating pool
  of outbound IPs it does not publish, so an allowlist is unenforceable here rather than merely
  inconvenient — authorising the single IP from Brevo's warning email just defers the same failure.
  Accepted risk: a leaked SMTP key could send mail as us from anywhere (a phishing primitive, which
  is why Brevo defaults it on). Bounded by the key living in exactly one place (Supabase's dashboard,
  never the repo) and expiring 2027-08-16. **Revisit if we ever move to a dedicated sending IP.**
- **The Supabase service-role key is not stored anywhere in this project.** Not an oversight —
  nothing in the design needs it, and its absence means no code path can accidentally bypass RLS.
- **`CRON_SECRET` is intentionally absent from `.env.local`.** The keep-alive route only enforces it
  in production, so leaving it unset keeps the endpoint callable locally for testing.

**Notable asymmetries:**

- **Anthropic is the only vendor with no graceful degradation.** Gemini, Blob, and Upstash all have
  defined fallbacks; a Claude outage means no stories, full stop.
- **Brevo fails invisibly.** Nothing in the app surfaces "email isn't sending" — signed-in users
  notice nothing, and only *new* users hit the wall. Worth a manual sign-in test after any SMTP or
  template change.
- **Supabase's publishable key being public is safe only because RLS is on.** If a future table ships
  without RLS enabled, that key becomes an open door to it. Enable RLS in the same migration that
  creates any new table, never as a follow-up.
- **Vercel Blob cuts off rather than bills.** Good for cost safety, bad for uptime — covers stop
  loading rather than generating a surprise invoice. Related: #95 (covers upload uncompressed,
  ~5x storage waste), which brings that ceiling closer than it should be.

## Runbook: cover pictures left behind by an account delete

`/api/delete-account` retries each cover delete 3 times. If one still fails (a Vercel Blob outage),
the account is deleted anyway, the parent is told "N cover pictures couldn't be removed right away",
and the URLs are logged. Since the story rows are already gone, nothing will ever retry them, so
clean them up by hand:

1. Vercel dashboard → the project → **Logs**. Search for `cover(s) left behind after retries`.
2. Copy the `https://….public.blob.vercel-storage.com/story-covers/…` URLs from that log line.
3. Vercel dashboard → **Storage** → the Blob store → find each file by name → **Delete**.

Should be rare. If it happens more than once, that's the cue to build an automatic retry queue.
