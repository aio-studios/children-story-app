import { useSyncExternalStore } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "./supabase/client";
import { clearLocalStoryState } from "./storyHistory";

// Client-side view of "who is signed in", in the same useSyncExternalStore shape as the other stores
// (see storyHistory.ts / useLayoutMode.ts).
//
// SECURITY: this reflects the locally-stored session and is NOT revalidated against the auth server.
// It decides what the UI *shows* - never what data is reachable. Every read/write is gated by RLS in
// Postgres, and server code that needs a trustworthy identity calls supabase.auth.getUser().
export type SessionState = {
  user: User | null;
  // Distinguishes "definitely signed out" from "haven't heard back yet", so the Library can show a
  // skeleton instead of flashing the guest empty state at every signed-in user on load.
  loading: boolean;
};

type Listener = () => void;
const listeners = new Set<Listener>();

// useSyncExternalStore compares snapshots by identity, so this must be a single mutable reference
// that is replaced only on a real change - never rebuilt per call.
let snapshot: SessionState = { user: null, loading: true };

// Stable constant: returning a fresh object from getServerSnapshot causes an infinite render loop.
const SERVER_SNAPSHOT: SessionState = { user: null, loading: true };

function setSnapshot(next: SessionState) {
  if (snapshot.user?.id === next.user?.id && snapshot.loading === next.loading) return;
  snapshot = next;
  listeners.forEach((listener) => listener());
}

let unsubscribeAuth: (() => void) | null = null;

function subscribe(listener: Listener) {
  listeners.add(listener);
  if (listeners.size === 1) {
    // onAuthStateChange fires an immediate INITIAL_SESSION event, so this resolves `loading` on its
    // own - no separate getSession() call needed.
    const { data } = createClient().auth.onAuthStateChange((_event, session) => {
      setSnapshot({ user: session?.user ?? null, loading: false });
    });
    unsubscribeAuth = () => data.subscription.unsubscribe();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribeAuth?.();
      unsubscribeAuth = null;
      // Reset to the pre-subscription state. Without this, the module keeps the last known snapshot
      // with loading:false, so a later remount renders that stale value before onAuthStateChange has
      // re-reported - showing a signed-out user as still signed in if the sign-out happened (another
      // tab, an expired session) while nothing was subscribed. No notify(): there are no listeners.
      snapshot = { user: null, loading: true };
    }
  };
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribe, () => snapshot, () => SERVER_SNAPSHOT);
}

export type MagicLinkResult = { ok: true } | { ok: false; message: string };

// Sends the sign-in email. `emailRedirectTo` is what the email template reads as {{ .RedirectTo }},
// which is why localhost and production both work without per-environment template edits - the host
// still has to be in Supabase's redirect allowlist, so this can't be pointed anywhere.
export async function sendMagicLink(email: string): Promise<MagicLinkResult> {
  const { error } = await createClient().auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: `${window.location.origin}/auth/callback`,
      shouldCreateUser: true,
    },
  });
  if (error) {
    console.error("Magic link request failed:", error.message);
    if (error.status === 429) {
      return { ok: false, message: "We can't send another code just yet. Wait a minute, then try again." };
    }
    return { ok: false, message: "We couldn't send that code. Check the address and try again." };
  }
  return { ok: true };
}

// The other way to use that same email: typing its code where you asked for it. A link opened from a
// mail app lands in whatever browser that app uses, and a guest's story only exists in the browser it
// was made in - so the link alone signed people in and left the story behind.
export async function verifyEmailCode(email: string, code: string): Promise<MagicLinkResult> {
  const { error } = await createClient().auth.verifyOtp({ email, token: code, type: "email" });
  if (!error) return { ok: true };
  console.error("Sign-in code failed:", error.message);
  if (error.status === 429) return { ok: false, message: "Too many tries. Wait a minute, then try again." };
  if (!error.status || error.status >= 500) {
    return { ok: false, message: "We couldn't check that code. Check your connection and try again." };
  }
  // One message for wrong, used and expired: Supabase doesn't tell them apart either.
  return { ok: false, message: "That code didn't work. Check it, or send a new one." };
}

// Clearing local story state is shared-device hygiene: without it, signing out on the family iPad
// leaves the last story sitting on Home for the next person - and leaves the sticky "has created a
// story" flag set, which would greet them as a returning user.
// `scope: "local"` because auth-js defaults to "global", which would also sign the parent out on
// every other device - signing out of the family iPad must not sign them out of their own phone.
export async function signOut(): Promise<void> {
  const { error } = await createClient().auth.signOut({ scope: "local" });
  // auth-js returns its errors. Most still end the session on this device, but one doesn't: an expired
  // session it can't refresh, usually because we're offline. The store above has already heard if the
  // session ended, so a user still in it means nobody was signed out.
  if (error && snapshot.user) throw error;
  clearLocalStoryState();
}
