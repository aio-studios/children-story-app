import { attachRowId, getContinueTitle, getUnsavedStory, storyIdentity } from "./storyHistory";
import { importStory } from "./storyRepo";

// Guest -> signed-in (#92 Step 11). Someone who signs in to keep the story they just read expects it
// to be in their library, but it only exists in this browser's continue slot, which the next story
// overwrites. So whenever a signed-in user opens the app, a slot with no row behind it gets one. That
// also retries any earlier save that failed.

export type ImportNotice = { status: "saved" | "full"; title: string };

// Shared so that React's double-run effects in development, or a quick remount, wait on one attempt.
let inFlight: Promise<ImportNotice | null> | null = null;

// The normal save of a story just made while signed in. Its slot has no row id until that insert comes
// back, so without waiting, leaving for the Library and returning mid-save would import it twice.
let pendingSave: Promise<unknown> = Promise.resolve();
export function trackSave(save: Promise<unknown>): void {
  pendingSave = Promise.allSettled([pendingSave, save]);
}

// Resolves to what to tell the user, or null for "nothing to say". A failure is also null: the story is
// still in the slot and the next visit tries again.
export function importGuestStory(userId: string): Promise<ImportNotice | null> {
  inFlight ??= run(userId).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(userId: string): Promise<ImportNotice | null> {
  await pendingSave;
  const story = getUnsavedStory();
  if (!story) return null;
  const title = getContinueTitle(story);
  try {
    const rowId = await importStory(rowIdFor(userId, storyIdentity(story)), story, userId);
    if (!rowId) return { status: "full", title };
    // Only if the slot still holds this story: another one may have replaced it during the round trip.
    attachRowId(rowId, story);
    return { status: "saved", title };
  } catch {
    return null;
  }
}

// The row id is worked out from the account and the story, not generated, so a second attempt lands on
// the first one's row instead of making a copy. It can't be coordinated through localStorage: the
// email link opens a second tab, both tabs import at the same instant, and a write in one is not
// visible in the other right away.
//
// A plain 128-bit hash (cyrb128), not a cryptographic one: crypto.subtle is missing when testing on a
// phone over http, and nothing relies on the id being secret - RLS decides who can read a row.
function rowIdFor(userId: string, identity: string): string {
  const text = `${userId}:${identity}`;
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
  // Version 8 is the UUID format's "custom" kind, which is what this is.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
