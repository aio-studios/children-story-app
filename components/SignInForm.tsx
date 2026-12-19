"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { markSignInEmailSent } from "@/lib/signInPrompt";
import { sendMagicLink, verifyEmailCode } from "@/lib/useSession";

// The sign-in ask, as one reusable block: email field → "Send me a code" → type the code (or tap the
// link in the same email), with a resend cooldown. Lives in its own component because it is needed in
// places that are otherwise nothing alike - the Library's guest empty state (#92 Step 6) and the end-of-story sheet
// (Step 7). Two copies would drift the moment one of them fixed a cooldown or a validation message.

// How long before "Send again" comes back. Long enough that a double-tap can't spend two of Brevo's
// 300 daily emails, short enough that someone who genuinely didn't get the mail isn't stuck.
const RESEND_COOLDOWN_S = 45;

// Deliberately loose: the real check is whether the email arrives. A strict regex only ever rejects
// addresses that are actually valid (+ tags, new TLDs, unicode locals) - the failure mode we can't
// recover from, since there is no other way in.
function looksLikeEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 3 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

// Supabase's code length is a dashboard setting (6 to 10 digits), so the form takes any of them rather
// than breaking if it changes.
const MIN_CODE_LENGTH = 6;
const MAX_CODE_LENGTH = 10;

type Props = {
  /** Where the caller wants the copy to sit: the Library's inline block or Step 7's sheet. */
  className?: string;
  /** Autofocus the field. Off by default - correct for an inline block, wrong for a sheet that just
   *  slid up over a story a child is looking at. */
  autoFocus?: boolean;
  /** Fired once the email is actually away. The end-of-story sheet uses it to relabel its dismiss
   *  button from "Not now" to "Close" - and to stop treating that tap as a refusal worth snoozing,
   *  since someone waiting on an email is mid-sign-in, not declining. */
  onSent?: () => void;
};

export function SignInForm({ className, autoFocus = false, onSent }: Props) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  // The address the link actually went to, not whatever is in the field now - the confirmation has to
  // name what we sent to, so a typo is visible before someone sits waiting for mail that can't arrive.
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (status === "sending" || cooldown > 0) return;

    const trimmed = email.trim();
    if (!looksLikeEmail(trimmed)) {
      setError("That doesn't look like an email address.");
      return;
    }

    setError(null);
    setStatus("sending");
    const result = await sendMagicLink(trimmed);
    if (result.ok) {
      markSignInEmailSent();
      setSentTo(trimmed);
      setCode("");
      setStatus("sent");
      setCooldown(RESEND_COOLDOWN_S);
      onSent?.();
      return;
    }
    // Back to the form with the address still in it - retyping an email to retry is a small
    // indignity that costs us the sign-up.
    setStatus("idle");
    setError(result.message);
  }

  async function handleCodeSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (verifying) return;
    if (code.length < MIN_CODE_LENGTH) {
      setError("Type the whole code from the email.");
      return;
    }
    setError(null);
    setVerifying(true);
    const result = await verifyEmailCode(sentTo, code);
    setVerifying(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // Same landing spot as the link, and the screen that moves a guest's story into the library. From
    // /create itself there is nowhere to go, and pushing it again would scroll the story to the top.
    if (pathname !== "/create") router.push("/create");
  }

  if (status === "sent") {
    return (
      <form className={`sk-signin ${className ?? ""}`} onSubmit={handleCodeSubmit} noValidate>
        <p className="sk-signin-sent" role="status">
          <strong>Check your email.</strong> We sent a code to <span className="sk-signin-addr">{sentTo}</span>.
        </p>
        <label className="sk-form-label" htmlFor="sk-signin-code">
          Code from the email
        </label>
        <input
          id="sk-signin-code"
          className="sk-field sk-signin-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(event) => {
            // Digits only, so a code pasted with spaces still works.
            setCode(event.target.value.replace(/\D/g, "").slice(0, MAX_CODE_LENGTH));
            if (error) setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "sk-signin-error" : undefined}
        />
        {error && (
          <p className="sk-signin-error" id="sk-signin-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="sk-nav-btn sk-nav-btn-primary sk-signin-go" disabled={verifying}>
          {verifying ? "Signing in…" : "Sign in"}
        </button>
        <button
          type="button"
          className="sk-nav-btn"
          onClick={() => {
            setStatus("idle");
            setError(null);
          }}
          disabled={cooldown > 0}
        >
          {cooldown > 0 ? `Send again in ${cooldown}s` : "Send again"}
        </button>
      </form>
    );
  }

  return (
    <form className={`sk-signin ${className ?? ""}`} onSubmit={handleSubmit} noValidate>
      <label className="sk-form-label" htmlFor="sk-signin-email">
        Email
      </label>
      <input
        id="sk-signin-email"
        className="sk-field font-normal"
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="you@example.com"
        value={email}
        autoFocus={autoFocus}
        onChange={(event) => {
          setEmail(event.target.value);
          if (error) setError(null);
        }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "sk-signin-error" : undefined}
      />
      {error && (
        <p className="sk-signin-error" id="sk-signin-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="sk-nav-btn sk-nav-btn-primary sk-signin-go" disabled={status === "sending"}>
        {status === "sending" ? "Sending…" : "Send me a code"}
      </button>
    </form>
  );
}
