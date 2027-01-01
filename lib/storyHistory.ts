import { useSyncExternalStore } from "react";
import { InteractiveStory } from "./interactive";
import { GenreSelection, LessonSelection, ReadingLevel, SelectedCharacter, StoryLength, Tone } from "./types";

const CONTINUE_STORY_KEY = "storykins:continue-story";
// "Has ever created a story" - persisted separately from the continue-slot so a returning user who
// finished (and thus cleared) their story still gets a returning greeting, not "make your first
// story" (#82 part 1). The slot comes and goes; this flag is sticky.
const HAS_CREATED_KEY = "storykins:has-created";

// Keeps the full selection set (not just genre) so resuming a story and hitting "Regenerate"
// reuses the exact original setup instead of pairing a restored genre with stale/default character state.
export type ClassicContinueStory = {
  // Absent on stories saved before interactive mode existed - treated as classic (see isValid* below).
  mode?: "classic";
  // The `public.stories` row this slot mirrors, for a signed-in user. Absent for a guest, and absent
  // for the moment between a story appearing on screen and its insert coming back with an id (see
  // attachRowId). Its only job is to answer "is the story on the Continue card the one that was just
  // deleted from the Library?" - nothing reads it to fetch anything.
  id?: string;
  title: string;
  story: string;
  genre: GenreSelection;
  character: SelectedCharacter;
  length: StoryLength;
  readingLevel: ReadingLevel;
  tone: Tone;
  lesson: LessonSelection;
  // Optional: only present when the story was generated with an illustration (#38). A resumed
  // story restores its cover from here without re-generating (and re-paying for) the image.
  imageUrl?: string;
  // How far the reader has read, 0-1 (from scroll position for classic, arc progress for
  // interactive). Feeds Home's Continue card % + bar (#61, D3). Absent on stories saved before this
  // existed - treated as 0 (see getContinueProgress).
  progress?: number;
  // Cumulative active reading time (ms), accumulated by the classic reader across sessions. Gates
  // "complete" together with progress so a quick fast-scroll to the bottom doesn't retire the card
  // before the story was actually read (UAT). Absent = 0.
  timeSpent?: number;
  savedAt: number;
};

// An in-progress (or finished) interactive story (#37), so Home can resume it mid-beat.
export type InteractiveContinueStory = {
  mode: "interactive";
  // See ClassicContinueStory.id.
  id?: string;
  interactive: InteractiveStory;
  imageUrl?: string;
  progress?: number;
  timeSpent?: number;
  savedAt: number;
};

export type ContinueStory = ClassicContinueStory | InteractiveContinueStory;

type Listener = () => void;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// useSyncExternalStore requires getSnapshot to return a stable reference when the underlying
// value hasn't changed - cache the parsed value against the raw string so repeated reads between
// writes return the same object instead of a fresh one from JSON.parse every call.
let cachedRaw: string | null = null;
let cachedValue: ContinueStory | null = null;

// Shallow shape check so a structurally-incompatible stored value (a future schema change,
// hand-edited localStorage) falls back to "no continue story" instead of crashing downstream
// on an unexpected shape.
function isValidClassic(v: Record<string, unknown>): boolean {
  return (
    typeof v.title === "string" &&
    typeof v.story === "string" &&
    typeof v.genre === "object" &&
    typeof v.character === "object" &&
    typeof v.length === "string" &&
    typeof v.readingLevel === "string" &&
    typeof v.tone === "string" &&
    typeof v.lesson === "object" &&
    (v.imageUrl === undefined || typeof v.imageUrl === "string") &&
    (v.progress === undefined || typeof v.progress === "number") &&
    (v.timeSpent === undefined || typeof v.timeSpent === "number") &&
    typeof v.savedAt === "number"
  );
}

function isValidArc(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const arc = value as Record<string, unknown>;
  return typeof arc.min === "number" && typeof arc.max === "number" && typeof arc.current === "number";
}

function isValidInteractive(v: Record<string, unknown>): boolean {
  const s = v.interactive;
  if (typeof s !== "object" || s === null) return false;
  const story = s as Record<string, unknown>;
  return (
    typeof story.title === "string" &&
    typeof story.selections === "object" &&
    story.selections !== null &&
    isValidArc(story.arc) &&
    Array.isArray(story.beats) &&
    Array.isArray(story.choices) &&
    typeof story.ended === "boolean" &&
    (v.imageUrl === undefined || typeof v.imageUrl === "string") &&
    (v.progress === undefined || typeof v.progress === "number") &&
    (v.timeSpent === undefined || typeof v.timeSpent === "number") &&
    typeof v.savedAt === "number"
  );
}

// Exported so the Supabase mapper (lib/stories.ts) validates a DB row against the SAME shape check
// as a localStorage slot, rather than growing a second, silently-diverging definition of "valid
// story". A row's jsonb columns are as untrusted as localStorage: both are round-tripped JSON that a
// schema change can leave stale.
export function isValidContinueStory(value: unknown): value is ContinueStory {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.mode === "interactive" ? isValidInteractive(v) : isValidClassic(v);
}

function parseSnapshot(raw: string | null): ContinueStory | null {
  if (raw === cachedRaw) return cachedValue;
  cachedRaw = raw;
  if (!raw) {
    cachedValue = null;
    return cachedValue;
  }
  try {
    const parsed = JSON.parse(raw);
    cachedValue = isValidContinueStory(parsed) ? parsed : null;
  } catch {
    cachedValue = null;
  }
  return cachedValue;
}

// localStorage access itself (not just quota) can throw - Safari private browsing, Lockdown
// Mode, strict storage-blocking policies. Treat any failure here as "no continue story" rather
// than letting it crash the Home render or swallow an otherwise-successful story generation.
function getSnapshot(): ContinueStory | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(CONTINUE_STORY_KEY);
  } catch {
    raw = null;
  }
  return parseSnapshot(raw);
}

function getServerSnapshot(): ContinueStory | null {
  return null;
}

// Distributes Omit across the union so each variant keeps its discriminant while dropping savedAt.
type Saveable<T> = T extends unknown ? Omit<T, "savedAt"> : never;

// The store stamps its own save time, so callers never call Date.now() (an impure call the
// react-hooks purity rule rightly flags inside a component's render closure).
export function saveContinueStory(story: Saveable<ContinueStory>) {
  try {
    window.localStorage.setItem(CONTINUE_STORY_KEY, JSON.stringify({ ...story, savedAt: Date.now() }));
    // Sticky "has ever created" flag for the greeting (#82) - set alongside the slot, but never
    // cleared by clearContinueStory, so finishing a story doesn't revert Home to "first story".
    window.localStorage.setItem(HAS_CREATED_KEY, "1");
  } catch {
    return;
  }
  notify();
}

// Merges the reader's LAST position (0-1) + cumulative active reading time (ms) into the EXISTING
// slot, without touching its story/cover/savedAt. `timeSpentMs` is absolute (the reader passes
// base-at-mount + this-session), so repeated throttled calls are idempotent, not additive. No-op when
// there's no slot or it's unreadable, so a stray call can never create or corrupt one.
// Position is last-left (not furthest): the reader restores this exact spot on resume (see
// StoryReader), so "left at 40%, come back" reopens at 40% and the card reflects it (UAT 2026-08-07).
// Returns whether it actually wrote, so a caller mirroring progress elsewhere (the library row for a
// signed-in reader) fires on exactly the same schedule as the local write instead of on every
// throttled tick.
export function saveProgress(fraction: number, timeSpentMs: number): boolean {
  const clamped = Math.max(0, Math.min(1, fraction));
  const time = Math.max(0, Math.round(timeSpentMs));
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(CONTINUE_STORY_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!isValidContinueStory(parsed)) return false;
  if (parsed.progress === clamped && parsed.timeSpent === time) return false; // no change - skip the write
  // No notify() on purpose: Home isn't mounted while reading, and it reads fresh progress via
  // getSnapshot when it (re)mounts on navigation. A live notify here would only re-render the reader
  // (through page's useContinueStory subscription) on every throttled write, for no benefit.
  try {
    window.localStorage.setItem(CONTINUE_STORY_KEY, JSON.stringify({ ...parsed, progress: clamped, timeSpent: time }));
  } catch {
    return false;
  }
  return true;
}

// Rewrites the slot for the story ALREADY on screen, keeping the library row id that attachRowId
// stamped on it. saveContinueStory replaces the slot wholesale, which is right when a DIFFERENT
// story takes the screen and wrong for every in-place update of the same one - a cover landing, the
// next interactive beat. Those were dropping the id, which is invisible until someone deletes that
// story from the Library and Home keeps offering to resume it: clearContinueStoryForRow matches on
// the id, and there was no longer one to match.
export function updateContinueStory(story: Saveable<ContinueStory>) {
  const existing = readSlot();
  // Another tab may have put a different story in the slot. Carrying ITS row id onto this one would
  // save this story over that one in the library.
  if (!existing || !isSameStory(existing, story)) {
    saveContinueStory(story);
    return;
  }
  // Carry forward everything this caller isn't itself changing. The row id, and - just as important -
  // how far the reader has already got: these updates land while the story is ON SCREEN and being
  // read, so a cover arriving twenty seconds in would otherwise hand the slot back at 0% and resume
  // at the top of a story already half finished. Note this has to happen with or without an id: a
  // guest has no row to fall back on, so for them the slot IS the only copy of their progress.
  // An interactive beat passes its own progress, and that rightly wins over the stored one.
  const merged: Saveable<ContinueStory> = { ...story };
  if (existing.id) merged.id = existing.id;
  if (merged.progress === undefined) merged.progress = existing.progress;
  if (merged.timeSpent === undefined) merged.timeSpent = existing.timeSpent;
  // A cover can reach the slot while the story isn't on screen (attachCover), so the caller may not know.
  if (merged.imageUrl === undefined) merged.imageUrl = existing.imageUrl;
  saveContinueStory(merged);
}

// Stamps the library row id onto the slot already on screen, once the insert that created it comes
// back. Merged into the existing slot rather than passed to saveContinueStory, because the id arrives
// a round trip AFTER the story does - and rewriting the whole slot here would clobber any progress
// written in between. Same merge-don't-replace shape as saveProgress above.
export function attachRowId(rowId: string, expected?: Saveable<ContinueStory>) {
  const slot = readSlot();
  if (!slot || slot.id === rowId) return;
  // With `expected`, attach only to a slot that is still that story and has no row yet - for an
  // insert that came back after the user moved on, when the slot may already hold something else.
  if (expected && (slot.id || !isSameStory(slot, expected))) return;
  writeSlot({ ...slot, id: rowId });
}

// Puts a finished cover on the slot, if it still holds the story the cover was painted for. Returns
// whether it did. Never creates a slot: by now the reader may have finished with that story.
export function attachCover(imageUrl: string, story: Saveable<ContinueStory>): boolean {
  const slot = readSlot();
  if (!slot || !isSameStory(slot, story)) return false;
  writeSlot({ ...slot, imageUrl });
  return true;
}

// The cover the slot holds right now, for a caller whose rendered copy of the slot may be out of date.
export function getSlotCover(): string | null {
  return readSlot()?.imageUrl ?? null;
}

// The slot's story, if no library row backs it yet (#92 Step 11).
export function getUnsavedStory(): ContinueStory | null {
  const slot = readSlot();
  return slot && !slot.id ? slot : null;
}

// The slot, if it holds `story` and a library row backs it.
export function savedSlotFor(story: Saveable<ContinueStory>): (ContinueStory & { id: string }) | null {
  const slot = readSlot();
  return slot?.id && isSameStory(slot, story) ? { ...slot, id: slot.id } : null;
}

export function isSameStory(a: Saveable<ContinueStory>, b: Saveable<ContinueStory>): boolean {
  return storyIdentity(a) === storyIdentity(b);
}

// The part of a story that never changes while it is being read: an interactive one grows beats, and
// either kind can gain a cover.
export function storyIdentity(story: Saveable<ContinueStory>): string {
  return story.mode === "interactive"
    ? JSON.stringify(["interactive", story.interactive.title, story.interactive.beats[0]])
    : JSON.stringify(["classic", story.story]);
}

// Clears the slot only if it is mirroring the row that was just deleted. Deleting a story from the
// Library has to take its Continue card with it - otherwise Home keeps offering to resume a story
// that no longer exists anywhere. Scoped by id so deleting story #14 doesn't wipe the Continue card
// for story #3.
export function clearContinueStoryForRow(rowId: string) {
  const slot = readSlot();
  if (slot?.id !== rowId) return;
  clearContinueStory();
}

// Reads and validates the slot for the merge helpers above. Every failure mode (storage blocked,
// unparseable, stale shape) is the same answer: there is no slot to merge into.
function readSlot(): ContinueStory | null {
  try {
    const raw = window.localStorage.getItem(CONTINUE_STORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidContinueStory(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeSlot(slot: ContinueStory) {
  try {
    window.localStorage.setItem(CONTINUE_STORY_KEY, JSON.stringify(slot));
  } catch {
    return;
  }
  notify();
}

export function clearContinueStory() {
  try {
    window.localStorage.removeItem(CONTINUE_STORY_KEY);
  } catch {
    return;
  }
  notify();
}

// Sign-out hygiene on a shared device: clears the continue slot AND the sticky "has ever created"
// flag. Separate from clearContinueStory on purpose - that one must leave the flag alone, since
// finishing a story shouldn't revert Home to "make your first story" (#82). Only signing out means
// "this is someone else's device now", and leaving the flag set would greet the next person as a
// returning user.
export function clearLocalStoryState() {
  try {
    window.localStorage.removeItem(CONTINUE_STORY_KEY);
    window.localStorage.removeItem(HAS_CREATED_KEY);
  } catch {
    /* storage blocked (private mode / lockdown) - nothing was persisted to clear */
  }
  notify();
}

export function useContinueStory(): ContinueStory | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

// Reuses the same listener set (saveContinueStory calls notify()), so Home re-renders the greeting
// the moment the flag flips. SSR/first paint assume false and reconcile on mount.
function getHasCreatedSnapshot(): boolean {
  try {
    return window.localStorage.getItem(HAS_CREATED_KEY) === "1";
  } catch {
    return false;
  }
}

export function useHasCreatedStory(): boolean {
  return useSyncExternalStore(subscribe, getHasCreatedSnapshot, () => false);
}

// Slot accessors that work across both variants, so Home can render one "Continue" card without
// caring whether the in-progress story is classic or interactive.
export function getContinueTitle(slot: ContinueStory): string {
  return slot.mode === "interactive" ? slot.interactive.title : slot.title;
}

export function getContinueGenre(slot: ContinueStory): GenreSelection {
  return slot.mode === "interactive" ? slot.interactive.selections.genre : slot.genre;
}

// Back-compat: a slot saved before `progress` existed (or a hand-edited one) reads as 0. Clamped so
// a bad stored value can't overflow the Continue card's bar.
export function getContinueProgress(slot: ContinueStory): number {
  return typeof slot.progress === "number" ? Math.max(0, Math.min(1, slot.progress)) : 0;
}

export function getContinueTimeSpent(slot: ContinueStory): number {
  return typeof slot.timeSpent === "number" && slot.timeSpent > 0 ? slot.timeSpent : 0;
}

// A finished story shouldn't offer "Continue" (UAT 2026-08-07). Interactive = reached its ending.
// Classic requires BOTH scrolled-to-the-end AND enough time spent (2 min quick / 10 min longer) - a
// quick fast-scroll to the bottom (or a short story that fits one screen, which reads as 100% at once)
// mustn't retire the card before the story was actually read.
const SCROLL_COMPLETE = 0.98;
const READ_TIME_MS: Record<StoryLength, number> = { quick: 2 * 60_000, longer: 10 * 60_000 };
export function isContinueComplete(slot: ContinueStory): boolean {
  if (slot.mode === "interactive") return slot.interactive.ended;
  return getContinueProgress(slot) >= SCROLL_COMPLETE && getContinueTimeSpent(slot) >= READ_TIME_MS[slot.length];
}
