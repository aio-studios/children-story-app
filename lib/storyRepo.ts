import { createClient } from "./supabase/client";
import { deleteCoverBlob } from "./coverBlob";
import { ContinueStory, isSameStory, storyIdentity } from "./storyHistory";
import { fromRow, toContentColumns, toRow, SavedStory, StoryRow } from "./stories";

// Data access for `public.stories`. Every Supabase call for stories lives here, so the hooks stay
// React-shaped and the mappers in stories.ts stay database-free.
//
// SECURITY: none of these filter by user_id on read. That is deliberate, not an oversight - RLS does
// it in Postgres, and a client-side `.eq("user_id", …)` would only be decoration over the real
// control. The one place user_id appears is the insert, where the column is NOT NULL and the
// `with check` policy verifies it matches the caller.
//
// These throw on failure rather than returning null. A caller that must not break the app (auto-save
// on create) catches; a caller that has a UI for it (the Library) surfaces the message.

// Distributes across the union so each variant keeps its discriminant - same trick as elsewhere.
type WithoutSavedAt<T> = T extends unknown ? Omit<T, "savedAt"> : never;

const COLUMNS = "id,user_id,mode,title,selections,content,image_url,progress,time_spent,opened,created_at,updated_at";

// How many stories a signed-in user keeps. Anything past this is evicted oldest-first by
// `updated_at` - the same order the Library lists them in, so the story about to go is always the
// last card on screen rather than a surprise from the middle.
export const LIBRARY_LIMIT = 20;

// Ceiling on how many rows one eviction pass will remove. Normally it deletes exactly one (a save
// pushed the count from 20 to 21); the headroom is for a library that drifted over the cap while
// evictions were failing, so it still converges instead of trimming one row per save forever.
const EVICTION_BATCH = 50;

// What the caller knows about the row currently backing the story on screen. Deliberately does NOT
// carry the cover URL: the client's copy of it lags the database by a round trip (a cover that has
// just been generated is on screen before the PATCH attaching it has committed), and deciding what
// to delete from a stale value is how a saved story loses its cover. The row itself is the authority.
export type PreviousRow = { id: string; opened: boolean };

// The row isn't there any more (deleted, evicted, or not this user's), as opposed to a save that
// failed and may work next time.
export class StoryGoneError extends Error {}

function fail(action: string, message: string): never {
  // The raw Supabase message goes to the console for us; callers show their own copy to the user.
  console.error(`stories: ${action} failed —`, message);
  throw new Error(message);
}

// Newest-first by `updated_at`, which is the same order eviction uses - so the story about to be
// evicted is always the last one on this list, never a surprise from the middle.
export async function listStories(): Promise<SavedStory[]> {
  const { data, error } = await createClient()
    .from("stories")
    .select(COLUMNS)
    .order("updated_at", { ascending: false })
    .returns<StoryRow[]>();

  if (error) fail("list", error.message);

  // A row that doesn't map is dropped, not thrown on: one corrupt story costs one card, not the
  // whole Library. fromRow already logs nothing, so count them here to make the loss visible.
  const mapped = (data ?? []).map(fromRow);
  const usable = mapped.filter((story): story is SavedStory => story !== null);
  if (usable.length !== mapped.length) {
    console.warn(`stories: ${mapped.length - usable.length} row(s) failed to map and were skipped`);
  }
  return usable;
}

// Returns null for "no such story", which under RLS also covers "someone else's story" - the row
// simply isn't visible, so this cannot be used to probe whether an id exists.
export async function getStory(id: string): Promise<SavedStory | null> {
  const { data, error } = await createClient()
    .from("stories")
    .select(COLUMNS)
    .eq("id", id)
    .maybeSingle<StoryRow>();

  // 22P02 is "invalid input syntax for type uuid" - a hand-typed or stale URL, not an outage. It
  // must read as not-found, or the reader offers a Try again that can never succeed.
  if (error && error.code === "22P02") return null;
  if (error) fail("get", error.message);
  return data ? fromRow(data) : null;
}

export async function insertStory(
  story: WithoutSavedAt<ContinueStory>,
  userId: string,
  opened = false,
): Promise<SavedStory> {
  const { data, error } = await createClient()
    .from("stories")
    .insert(toRow(story, userId, opened))
    .select(COLUMNS)
    .single<StoryRow>();

  if (error) fail("insert", error.message);

  const saved = fromRow(data);
  // The row we just wrote failing to map back means the mapper and the schema disagree. That is a
  // bug on our side, not a bad row, and it should be loud.
  if (!saved) fail("insert", "the saved story could not be read back");
  return saved;
}

// Saves a story that has no library row yet (#92 Step 11) and returns the id of the row holding it, or
// null if the library is full. `id` is derived from the story by the caller, so saving it again from
// another tab finds the first row.
//
// Full rather than evicting: nobody asked for this save, so it must not cost someone a story they
// already have. `opened` is true because the story has been on their screen - a regenerate must land
// beside it, never on top of it.
export async function importStory(
  id: string,
  story: WithoutSavedAt<ContinueStory>,
  userId: string,
): Promise<string | null> {
  const client = createClient();
  const { data, error } = await client
    .from("stories")
    .select(COLUMNS)
    .order("updated_at", { ascending: false })
    .limit(LIBRARY_LIMIT)
    .returns<StoryRow[]>();
  if (error) fail("import check", error.message);

  // Matched on the story as well as the id: a normal save uses a random id, and a reload before its
  // reply arrives leaves the row in place with nothing on the device pointing at it. Before the cap
  // check, because that same save may be what filled the library.
  const identity = storyIdentity(story);
  const existing = data?.find((row) => {
    const saved = fromRow(row);
    return row.id === id || (saved && storyIdentity(saved) === identity);
  });
  if (existing) {
    // The device may be ahead of that row: a cover or another page that landed after the save went out
    // had no row to go to. Its cover is kept if the device has none.
    await updateStory(existing.id, { ...story, imageUrl: story.imageUrl ?? existing.image_url ?? undefined });
    await saveStoryProgress(existing.id, story.progress ?? 0, story.timeSpent ?? 0);
    return existing.id;
  }
  if ((data?.length ?? 0) >= LIBRARY_LIMIT) return null;

  // "Ignore duplicates" because another tab may be inserting this same story right now.
  const { error: insertError } = await client
    .from("stories")
    .upsert({ ...toRow(story, userId, true), id }, { onConflict: "id", ignoreDuplicates: true });
  if (insertError) fail("import", insertError.message);
  return id;
}

// Overwrites the CONTENT of the row backing the story on screen: a cover finishing after the story
// is already being read, another interactive beat. Deliberately does not touch progress/time_spent
// (saveStoryProgress owns those - a late cover must not reset how far someone has read), nor
// `user_id` (fixed at insert) or `opened`.
export async function updateStory(
  id: string,
  story: WithoutSavedAt<ContinueStory>,
  // Regenerate only. toContentColumns deliberately leaves progress/time_spent alone, which is right
  // for a cover landing or another beat and wrong for a replace-in-place regenerate: a brand new
  // story would inherit the read state of the one it replaced and show up in the Library as already
  // finished - which also suppresses the end-of-story sign-in ask, since that reads the same rule.
  { resetProgress = false }: { resetProgress?: boolean } = {},
): Promise<SavedStory> {
  const columns: Partial<StoryRow> = toContentColumns(story);
  if (resetProgress) Object.assign(columns, { progress: 0, time_spent: 0 });
  // The same story never loses its cover: having none here means the caller hasn't heard about it yet.
  else if (!story.imageUrl) delete columns.image_url;
  const { data, error } = await createClient()
    .from("stories")
    .update(columns)
    .eq("id", id)
    .select(COLUMNS)
    .maybeSingle<StoryRow>();

  if (error) fail("update", error.message);
  // RLS turns "not yours" into zero rows rather than an error, and a story deleted in another tab
  // looks identical. Both mean the same thing to the caller: this row is gone, stop syncing to it.
  if (!data) {
    console.error("stories: update failed — that story no longer exists");
    throw new StoryGoneError("that story no longer exists");
  }

  const saved = fromRow(data);
  if (!saved) fail("update", "the saved story could not be read back");
  return saved;
}

// Puts a finished cover on a row, touching nothing else: by the time it arrives the story may have more
// pages than the caller knows about. Returns false if the row is gone or a regenerate has put a
// different story in it.
export async function saveCover(
  id: string,
  story: WithoutSavedAt<ContinueStory>,
  imageUrl: string,
): Promise<boolean> {
  const current = await getStory(id);
  if (!current || !isSameStory(current, story)) return false;
  const { data, error } = await createClient()
    .from("stories")
    .update({ image_url: imageUrl })
    .eq("id", id)
    // In case a regenerate lands between the check above and this write.
    .eq("title", story.mode === "interactive" ? story.interactive.title : story.title)
    .select("id");
  if (error) fail("save cover", error.message);
  return (data ?? []).length > 0;
}

// Saves a NEWLY generated story - a first generation, or a regenerate.
//
// Regenerating replaces the previous row in place, but ONLY if nobody ever opened it. Hitting
// "Try again" three times before reading should leave one story in the library, not three drafts;
// but a story someone actually read is theirs to keep, and the regenerate becomes a new row beside it.
export async function saveNewStory(
  story: WithoutSavedAt<ContinueStory>,
  userId: string,
  previous: PreviousRow | null,
): Promise<SavedStory> {
  if (previous && !previous.opened) {
    // Read the cover this row ACTUALLY points at, immediately before overwriting it. Postgres
    // UPDATE ... RETURNING gives back the new row, not the old one, and the client's cached value
    // can be a round trip behind - so the pre-update value is fetched here rather than passed in.
    const displaced = await currentCover(previous.id);
    const saved = await updateStory(previous.id, story, { resetProgress: true });
    // Nothing references `displaced` any more: that row was its only reference and now points
    // somewhere else (usually nowhere - a freshly generated story has no cover yet). Deleted only
    // AFTER the update commits, so a failed update leaves the story on screen with its cover intact.
    if (displaced && displaced !== saved.imageUrl) deleteCoverBlob(displaced);
    return saved;
  }
  return insertStory(story, userId);
}

// The cover a row currently points at. Its own query rather than a field on the caller's cached row:
// this is read at the exact moment a cover is about to be orphaned, and a stale answer here either
// leaks a Blob or deletes one a saved story still needs. Returns null if the row is gone, which
// correctly means "nothing to clean up".
//
// Deliberately does NOT throw on a failed read, unlike everything else here. Both callers are about
// to change the row itself, and a cleanup lookup must not be able to abort the write it precedes -
// that would trade a leaked Blob worth a fraction of a cent for a story that never got saved. An
// unreadable cover is treated as "nothing to clean up", which leaks in the safe direction.
async function currentCover(id: string): Promise<string | null> {
  const { data, error } = await createClient()
    .from("stories")
    .select("image_url")
    .eq("id", id)
    .maybeSingle<Pick<StoryRow, "image_url">>();

  if (error) {
    console.error("stories: read cover failed —", error.message);
    return null;
  }
  return data?.image_url ?? null;
}

// Set once, when the reader actually mounts. This is what makes "regenerate replaces the unread
// story in place" safe: a story someone has opened is never silently overwritten.
export async function markOpened(id: string): Promise<void> {
  const { error } = await createClient().from("stories").update({ opened: true }).eq("id", id);
  if (error) fail("markOpened", error.message);
}

// Mirrors storyHistory.saveProgress: `timeSpent` is absolute, not a delta, so repeated throttled
// calls are idempotent. Touching a row bumps `updated_at` via migration 002's trigger, which is what
// keeps the story being read at the front of the eviction queue rather than aging out mid-read.
export async function saveStoryProgress(id: string, progress: number, timeSpentMs: number): Promise<void> {
  const { error } = await createClient()
    .from("stories")
    .update({
      progress: Math.max(0, Math.min(1, progress)),
      time_spent: Math.max(0, Math.round(timeSpentMs)),
    })
    .eq("id", id);
  if (error) fail("saveProgress", error.message);
}

// Deleting a story takes its cover with it - a user delete, an eviction, or an account delete.
//
// Row first, Blob second, and only if the row actually went: a Blob deleted ahead of a row that
// survives is a visible story with a permanently broken cover, while the reverse leaves an orphan
// costing a fraction of a cent. The endpoint independently refuses any URL a row still points at
// (migration 003), so this ordering is enforced on both sides.
//
// The cover is read here rather than taken from the caller. A Library card can sit on screen for
// minutes while another tab regenerates that story and attaches a new cover, and deleting from the
// cached URL would then delete the cover the row no longer points at while orphaning the one it does
// - the same stale-value trap `currentCover` exists to close for replace-in-place.
export async function deleteStory(id: string): Promise<void> {
  const imageUrl = await currentCover(id);
  const { error } = await createClient().from("stories").delete().eq("id", id);
  if (error) fail("delete", error.message);
  deleteCoverBlob(imageUrl);
}

// Trims the library back to `limit`, deleting each evicted row's cover with it. Returns how many
// were removed so the caller can skip a refresh when nothing changed.
//
// The story that just triggered this is structurally safe: it was written moments ago, so migration
// 002's trigger puts it at the top of the `updated_at` order and it can never fall in the tail. The
// same is true of a story being read, whose progress writes keep bumping the column.
export async function evictBeyondLimit(limit = LIBRARY_LIMIT): Promise<number> {
  // Deliberately not listStories(): that maps rows and silently drops any that fail, so a corrupt
  // row would be invisible here and the library would sit permanently over the cap with no way to
  // trim it. Eviction needs one column and an order, not a mapper - deleteStory reads each row's
  // cover for itself.
  const { data, error } = await createClient()
    .from("stories")
    .select("id")
    .order("updated_at", { ascending: false })
    .range(limit, limit + EVICTION_BATCH - 1)
    .returns<Pick<StoryRow, "id">[]>();

  if (error) fail("evict", error.message);

  const stale = data ?? [];
  // Sequential rather than Promise.all: this is almost always one row, and a failure part-way must
  // not abandon the rows already deleted. Each is counted only once it is actually gone, so the
  // caller refreshes on a partial pass instead of leaving deleted stories on screen; the remainder
  // is retried by the next save.
  let evicted = 0;
  for (const row of stale) {
    try {
      await deleteStory(row.id);
      evicted++;
    } catch {
      // Already logged by fail(). Keep going: the next row may well delete cleanly.
    }
  }
  return evicted;
}
