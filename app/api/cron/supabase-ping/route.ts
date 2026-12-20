import { NextResponse } from "next/server";

// Supabase's Free tier pauses a project after about a week of low database activity, and a paused
// project drops out of DNS entirely: an outage, not a slow first request. vercel.json runs this daily
// against BOTH projects, because Vercel only runs crons from the production deployment, so the dev
// project can't keep itself awake.
//
// It also keeps Upstash awake (the rate-limit store): a free database that gets no requests for about
// 30 days is deleted. That happened in 2026 and left live with no story limit and no new covers.
//
// Plain fetch rather than supabase-js: this has to live on `main`, which has no Supabase client yet.
export const dynamic = "force-dynamic";

// Supabase's guidance is "a few user requests to the database each day", so one query is borderline.
const QUERIES_PER_PROJECT = 5;
// Covers all of a project's queries together, so a slow one can't outlast the function's time limit.
const TIMEOUT_MS = 10_000;

type PingResult = { project: string; ok: boolean; error?: string };

// fetch reports every network failure as "fetch failed"; the useful part (ENOTFOUND, which is what a
// paused or deleted project looks like) is on `cause`.
function describeError(error: unknown): string {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return cause instanceof Error ? cause.message : String(cause);
}

async function pingProject(
  project: string,
  url: string | undefined,
  publishableKey: string | undefined,
): Promise<PingResult> {
  if (!url || !publishableKey) {
    return { project, ok: false, error: "URL or key is not set" };
  }

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let i = 0; i < QUERIES_PER_PROJECT; i++) {
      // GET, not HEAD: a HEAD against a missing table has no error body. Row Level Security means
      // this signed-out caller always gets an empty list, never anyone's story.
      const response = await fetch(new URL("/rest/v1/stories?select=id&limit=1", url), {
        headers: { apikey: publishableKey },
        cache: "no-store",
        signal,
      });
      const body = await response.text();
      if (!response.ok) {
        return { project, ok: false, error: `HTTP ${response.status}: ${body.slice(0, 200)}` };
      }
    }
    return { project, ok: true };
  } catch (error) {
    return { project, ok: false, error: describeError(error) };
  }
}

async function pingUpstash(url: string | undefined, token: string | undefined): Promise<PingResult> {
  const project = "upstash";
  if (!url || !token) {
    return { project, ok: false, error: "URL or token is not set" };
  }

  try {
    // A write to one fixed key, outside the limiter's own "ratelimit" prefix. Each run overwrites the
    // last, so nothing builds up, and the value shows when the ping last worked.
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(["SET", "keep-alive", new Date().toISOString()]),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.text();
    if (!response.ok) {
      return { project, ok: false, error: `HTTP ${response.status}: ${body.slice(0, 200)}` };
    }
    return { project, ok: true };
  } catch (error) {
    return { project, ok: false, error: describeError(error) };
  }
}

export async function GET(request: Request) {
  // Vercel sends `Authorization: Bearer $CRON_SECRET` on cron calls when that env var is set.
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
      return new NextResponse("Unauthorized", { status: 401 });
    }
  } else if (process.env.NODE_ENV === "production") {
    // Fail closed: without a secret this would be a public database hit.
    console.error("CRON_SECRET is not set - refusing to run the keep-alive ping.");
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // Independent on purpose: one service being down must not stop the others from being pinged.
  const results = await Promise.all([
    pingProject(
      "live",
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
    pingProject("dev", process.env.DEV_SUPABASE_URL, process.env.DEV_SUPABASE_PUBLISHABLE_KEY),
    pingUpstash(process.env.KV_REST_API_URL, process.env.KV_REST_API_TOKEN),
  ]);

  const failures = results.filter((result) => !result.ok);
  for (const { project, error } of failures) {
    console.error(`Keep-alive ping failed (${project}): ${error}`);
  }

  // Non-200 so a failed ping shows up as a failed run in Vercel's cron logs.
  const ok = failures.length === 0;
  return NextResponse.json({ ok, results }, { status: ok ? 200 : 500 });
}
