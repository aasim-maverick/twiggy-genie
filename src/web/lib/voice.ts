/**
 * Voice, the parts that are not the browser.
 *
 * Speech goes in and out through the browser's own Web Speech API: nothing is
 * recorded by Twiggy, no audio reaches the server, and it costs nothing. What
 * the browser hears arrives as text and is sent as an ordinary chat message,
 * so a spoken "yes" passes through exactly the same policy and gate as a typed
 * one. This file holds the decisions around that which can be tested without
 * a microphone: what to read out, in which language, with which voice.
 */

export type VoiceLang = "en-IN" | "hi-IN";

const DEVANAGARI = /[\u0900-\u097F]/;

/** Hindi text is read by a Hindi voice, everything else by an Indian English one. */
export const langOf = (text: string): VoiceLang => (DEVANAGARI.test(text) ? "hi-IN" : "en-IN");

const MAX_SPOKEN = 420;

/**
 * A reply, as it should be said aloud. The screen shows the bill and the
 * cards; the voice should say the sentence, not read out punctuation, ids and
 * rupee signs.
 */
export function speakable(text: string, lang: VoiceLang = langOf(text)): string {
  let out = text
    // ids are for screens, not ears (removed before the markdown pass, which would eat their underscores)
    .replace(/\b(?:ord|cnf|rc|prf)_[A-Za-z0-9_-]+/g, "")
    .replace(/\s*[[(]\s*[DR]\d{3,4}\s*[\])]/g, "")
    .replace(/\b[DR]\d{3,4}\b/g, "")
    // markdown: emphasis, code, headings, list markers
    .replace(/[*`#]+/g, "")
    .replace(/^\s*(?:[-•]|\d+[.)])\s+/gm, "")
    // "₹1,234" is "1234 rupees"; "2 × Dosa" is "2 Dosa"
    .replace(/₹\s?(\d[\d,]*\d|\d)/g, (_m, n: string) => `${n.replace(/,/g, "")} ${lang === "hi-IN" ? "रुपये" : "rupees"}`)
    .replace(/\s[×x]\s/g, " ")
    // separators people draw but nobody says
    .replace(/\s*[|•·]\s*/g, ", ")
    .replace(/\s+[-–—]\s+/g, ", ")
    .replace(/\bmins?\b/g, "minutes")
    .replace(/[“”"]/g, "")
    .replace(/\s*\n+\s*/g, ". ")
    .replace(/([:.!?])\s*\./g, "$1")
    .replace(/\s+([.,!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (out.length > MAX_SPOKEN) {
    // Stop at the end of a sentence rather than mid-word; long answers are on the screen anyway.
    const cut = out.slice(0, MAX_SPOKEN);
    const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "), cut.lastIndexOf("। "));
    out = stop > 120 ? cut.slice(0, stop + 1) : `${cut.trimEnd()}.`;
  }
  return out;
}

export interface VoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

/**
 * The best installed voice for a language: the exact locale first (an Indian
 * accent for Indian names), then any voice of the same language, preferring
 * the more natural network voices. Null means "let the browser choose".
 */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], lang: VoiceLang): V | null {
  const norm = (l: string) => l.replace("_", "-").toLowerCase();
  const want = lang.toLowerCase();
  const base = want.split("-")[0]!;
  const score = (v: V) =>
    (norm(v.lang) === want ? 100 : norm(v.lang).startsWith(`${base}-`) || norm(v.lang) === base ? 40 : -1) +
    (/google|natural|neural|online/i.test(v.name) ? 10 : 0) +
    (v.default ? 1 : 0);
  const best = [...voices].filter((v) => score(v) >= 40).sort((a, b) => score(b) - score(a))[0];
  return best ?? null;
}

/**
 * How long a heard sentence waits on screen before it is sent. Speech
 * recognition mishears, and one of the things it can mishear is "yes", so the
 * words are shown first and anything the user does cancels the send.
 */
export const SEND_DELAY_MS = 1600;

/** What the microphone button should say for each state, for screen readers and the tooltip. */
export const MIC_LABEL = {
  idle: "Speak to Genie",
  listening: "Listening. Tap to stop",
  unsupported: "Voice input is not available in this browser",
  denied: "Microphone access was blocked. Allow it in the browser to speak to Genie",
} as const;

export type MicState = keyof typeof MIC_LABEL;
