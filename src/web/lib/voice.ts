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
  transcribing: "Working out what you said",
  unsupported: "Voice input is not available in this browser",
  denied: "Microphone access was blocked. Allow it in the browser to speak to Genie",
} as const;

export type MicState = keyof typeof MIC_LABEL;

/* -------------------------------------------------------------------------- */
/* Recording, for browsers without speech recognition of their own             */
/* -------------------------------------------------------------------------- */

/**
 * Which engine turns speech into text.
 *   browser  the browser's own recognition: free, instant, words appear as you speak.
 *   server   the page records a few seconds and Twiggy's server transcribes them with the
 *            language model. Used where the browser cannot: Firefox has no recognition,
 *            and Brave has the API with no service behind it, so it starts and stops at once.
 */
export type VoiceEngine = "browser" | "server";

/** Errors that mean the browser's recognition will never work here, as opposed to "try again". */
const DEAD_RECOGNITION = new Set(["network", "service-not-allowed", "language-not-supported"]);

/**
 * Should a failed attempt at browser recognition switch this browser to recording?
 * Yes when the browser said its speech service is unreachable, and yes when it gave up
 * almost at once with no words and no reason, which is how Brave behaves.
 */
export function recognitionIsDead(outcome: {
  error: string | null;
  heardAnything: boolean;
  elapsedMs: number;
}): boolean {
  if (outcome.heardAnything) return false;
  if (outcome.error && DEAD_RECOGNITION.has(outcome.error)) return true;
  // "no-speech" and "aborted" are ordinary; an instant, silent end is not.
  return outcome.error === null && outcome.elapsedMs < 1200;
}

export const WAV_SAMPLE_RATE = 16_000;

/** Many channels to one, by averaging. */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const length = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(length);
  for (const channel of channels) for (let i = 0; i < length; i++) out[i]! += channel[i]! / channels.length;
  return out;
}

/**
 * Brings a recording down to 16 kHz, which is all speech needs and makes the
 * upload about a third of the size. Each output sample is the average of the
 * input samples it replaces, which also keeps high frequencies from folding
 * back into the voice.
 */
export function downsample(samples: Float32Array, fromRate: number, toRate = WAV_SAMPLE_RATE): Float32Array {
  if (fromRate <= toRate) return samples;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j]!;
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

/** 16-bit mono PCM in a WAV container: the plainest audio format there is, and one every speech model reads. */
export function encodeWav(samples: Float32Array, sampleRate = WAV_SAMPLE_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // size of the format block
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes per second
  view.setUint16(32, 2, true); // bytes per sample
  view.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}

/** How loud a stretch of audio is: root mean square, 0 (silence) to 1. */
export function loudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  return Math.sqrt(sum / samples.length);
}

export interface SilenceOptions {
  /** Loudness above this counts as speech. */
  threshold?: number;
  /** Stop this long after the speaker goes quiet. */
  silenceMs?: number;
  /** Give up if nobody has spoken by now. */
  waitForSpeechMs?: number;
  /** Never record longer than this. */
  maxMs?: number;
}

export type ListenVerdict = "keep-listening" | "finished" | "nothing-said";

/**
 * Decides when a recording is over, the way a person would: wait for the
 * speaker to start, then stop a moment after they stop. Without it the user
 * would have to tap the microphone a second time to say "I'm done".
 * Fed with a loudness reading every 100 ms or so; pure, so it is tested with
 * made-up readings and a made-up clock.
 */
export function silenceDetector(startedAt: number, options: SilenceOptions = {}) {
  const threshold = options.threshold ?? 0.018;
  const silenceMs = options.silenceMs ?? 1300;
  const waitForSpeechMs = options.waitForSpeechMs ?? 6000;
  const maxMs = options.maxMs ?? 20_000;
  let spokeAt: number | null = null;
  let lastLoudAt: number | null = null;
  return {
    hasSpeech: () => spokeAt !== null,
    feed(level: number, now: number): ListenVerdict {
      if (level >= threshold) {
        spokeAt ??= now;
        lastLoudAt = now;
      }
      if (now - startedAt >= maxMs) return spokeAt === null ? "nothing-said" : "finished";
      if (spokeAt === null) return now - startedAt >= waitForSpeechMs ? "nothing-said" : "keep-listening";
      return now - (lastLoudAt ?? now) >= silenceMs ? "finished" : "keep-listening";
    },
  };
}
