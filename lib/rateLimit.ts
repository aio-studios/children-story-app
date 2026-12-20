import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const RATE_LIMIT_MAX_REQUESTS = 3;
const RATE_LIMIT_WINDOW = "60 s";

// Vercel's Upstash Marketplace integration injects KV_REST_API_URL/KV_REST_API_TOKEN
// (its "KV" naming), not the classic UPSTASH_REDIS_REST_URL/TOKEN that Redis.fromEnv() expects.
const redis = new Redis({
  url: process.env.KV_REST_API_URL!,
  token: process.env.KV_REST_API_TOKEN!,
});

// No `analytics: true` on any limiter here: it stores every IP address and account id with no expiry,
// and the privacy page promises they're forgotten within minutes.
const ratelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW),
  prefix: "ratelimit",
});

// Interactive mode advances one beat per tap, so the 3/60s story-start budget above would block
// normal stepping after three presses. Beats are cheap Haiku calls, so they get their own, more
// generous window (still capped to bound per-IP spend). Separate prefix = separate counter.
const STEP_RATE_LIMIT_MAX_REQUESTS = 15;
const stepRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(STEP_RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW),
  prefix: "ratelimit:step",
});

// Cover cleanup (#92, Step 5). The 3/60s budget above is sized for *paid generation*, and cleanup is
// the opposite kind of request: it costs nothing, and the thing it deletes is a Blob nothing
// references any more. Sharing that budget made normal use leak - three regenerates in a minute and
// the fourth cleanup is refused, with the row already gone so nothing can ever find that Blob again.
//
// A higher cap is safe here specifically because the route is guarded by `cover_is_referenced`
// (migration 003): the worst a caller can achieve is deleting orphans, which is what the endpoint
// exists to do. This cap bounds resource abuse (Blob API + one RPC per call), not damage.
const DELETE_RATE_LIMIT_MAX_REQUESTS = 60;
const deleteRatelimit = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(DELETE_RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW),
  prefix: "ratelimit:del",
});

// Per-connection ceiling for SIGNED-IN users (#92 Step 10). Signed-in users are limited per account
// (lib/rateLimitKey.ts), which fixes families sharing a router - but on its own it lets one person
// cycle through N throwaway accounts on one connection for N times the budget, on the two routes
// that cost real money. 10/min sits above a whole household (3 people x 3 stories = 9) and stops
// that trick. Guests never hit this: they are already limited per connection by the 3/min budget.
const CONNECTION_CEILING_MAX_REQUESTS = 10;
const connectionCeiling = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(CONNECTION_CEILING_MAX_REQUESTS, RATE_LIMIT_WINDOW),
  prefix: "ratelimit:conn",
});

// The same ceiling for interactive pages, which also cost money. Higher, because pages are tapped
// through quickly: three people at the 15/min step limit is 45.
const STEP_CONNECTION_CEILING_MAX_REQUESTS = 50;
const stepConnectionCeiling = new Ratelimit({
  redis,
  limiter: Ratelimit.slidingWindow(STEP_CONNECTION_CEILING_MAX_REQUESTS, RATE_LIMIT_WINDOW),
  prefix: "ratelimit:stepconn",
});

export async function checkStepConnectionCeiling(identifier: string): Promise<boolean> {
  try {
    const { success } = await stepConnectionCeiling.limit(identifier);
    return success;
  } catch (error) {
    console.error("Step connection ceiling check failed, failing open:", error);
    return true;
  }
}

export async function checkConnectionCeiling(identifier: string, failClosed = false): Promise<boolean> {
  try {
    const { success } = await connectionCeiling.limit(identifier);
    return success;
  } catch (error) {
    console.error(`Connection ceiling check failed, failing ${failClosed ? "closed" : "open"}:`, error);
    return !failClosed;
  }
}

// On an Upstash error we default to failing OPEN (allow the request) so a transient Redis blip
// doesn't break story generation for everyone. Callers guarding a paid endpoint (image generation)
// pass failClosed=true: there, an outage should block rather than leave per-IP spend uncapped (#47) -
// a missing cover degrades gracefully to the story-only reader.
export async function checkRateLimit(identifier: string, failClosed = false): Promise<boolean> {
  try {
    const { success } = await ratelimit.limit(identifier);
    return success;
  } catch (error) {
    console.error(`Rate limit check failed, failing ${failClosed ? "closed" : "open"}:`, error);
    return !failClosed;
  }
}

// Per-IP limiter for interactive beat steps (#37). Fails open like story generation - a transient
// Redis blip shouldn't strand a reader mid-story.
export async function checkStepRateLimit(identifier: string): Promise<boolean> {
  try {
    const { success } = await stepRatelimit.limit(identifier);
    return success;
  } catch (error) {
    console.error("Step rate limit check failed, failing open:", error);
    return true;
  }
}

// Per-IP limiter for cover cleanup. Fails open: a Redis blip must not turn into an orphaned Blob
// that nothing will ever reference again, and the route's own reference check is what actually
// protects saved stories.
export async function checkDeleteRateLimit(identifier: string): Promise<boolean> {
  try {
    const { success } = await deleteRatelimit.limit(identifier);
    return success;
  } catch (error) {
    console.error("Delete rate limit check failed, failing open:", error);
    return true;
  }
}
