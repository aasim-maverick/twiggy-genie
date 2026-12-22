"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { langOf, pickVoice, speakable, type MicState, type VoiceLang } from "../lib/voice";

/**
 * Voice ordering: speech in, speech out.
 *
 * Both directions use the browser's Web Speech API. The browser turns the
 * microphone into text and text into sound; Twiggy never receives audio and
 * pays for nothing. The text the browser hears is handed to the chat, where it
 * is shown and then sent like anything typed, so the turn policy and the
 * confirmation gate treat a spoken "yes" exactly as they treat a typed one.
 *
 * Support differs by browser (recognition works in Chrome, Edge and Safari;
 * not in Firefox), so every control built on this hides itself when its half
 * is missing, and typing always works.
 */

/* The parts of the Web Speech API we use. TypeScript's DOM library does not ship them. */
interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionCtor = new () => Recognition;

const recognitionCtor = (): RecognitionCtor | null => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

const never = () => () => undefined;
/** "io", "i", "o" or "": which halves of voice this browser has. Empty on the server, so the first paint matches. */
const capabilities = () => (recognitionCtor() ? "i" : "") + ("speechSynthesis" in window ? "o" : "");

const STORE = { lang: "twiggy.voice.lang", speak: "twiggy.voice.speak" };
const stored = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice simply lasts for this visit */
  }
};

export interface VoiceHandlers {
  /** Words so far, while the user is still speaking. */
  onInterim: (text: string) => void;
  /** The finished sentence. */
  onFinal: (text: string) => void;
}

export interface Voice {
  canListen: boolean;
  canSpeak: boolean;
  /** The language the microphone listens in. Hindi is transcribed in Devanagari. */
  lang: VoiceLang;
  setLang: (lang: VoiceLang) => void;
  /** Read Genie's replies aloud. */
  speakOn: boolean;
  setSpeakOn: (on: boolean) => void;
  mic: MicState;
  speaking: boolean;
  listen: () => void;
  stopListening: () => void;
  /** Says `text` (cleaned up for the ear), then calls `onDone`. */
  speak: (text: string, onDone?: () => void) => void;
  hush: () => void;
}

export function useVoice(handlers: VoiceHandlers): Voice {
  const caps = useSyncExternalStore(never, capabilities, () => "");
  const canListen = caps.includes("i");
  const canSpeak = caps.includes("o");

  const [lang, setLangState] = useState<VoiceLang>(() => (stored(STORE.lang) === "hi-IN" ? "hi-IN" : "en-IN"));
  const [speakOn, setSpeakState] = useState(() => stored(STORE.speak) === "1");
  const [mic, setMic] = useState<MicState>("idle");
  const [speaking, setSpeaking] = useState(false);

  const recognition = useRef<Recognition | null>(null);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  const hush = useCallback(() => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    recognition.current?.stop();
  }, []);

  const listen = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    hush(); // never listen to our own voice
    recognition.current?.abort();

    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false; // one sentence, then stop: an order is a turn, not a dictation
    rec.maxAlternatives = 1;
    let heard = "";
    let blocked = false;
    rec.onstart = () => setMic("listening");
    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        if (result.isFinal) heard += result[0].transcript;
        else interim += result[0].transcript;
      }
      latest.current.onInterim(`${heard}${interim}`.trim());
    };
    rec.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") blocked = true;
    };
    rec.onend = () => {
      if (recognition.current === rec) recognition.current = null;
      setMic(blocked ? "denied" : "idle");
      const text = heard.trim();
      if (text) latest.current.onFinal(text);
    };
    recognition.current = rec;
    try {
      rec.start();
    } catch {
      setMic("idle");
    }
  }, [lang, hush]);

  const speak = useCallback((text: string, onDone?: () => void) => {
    const said = speakable(text);
    if (!said || !("speechSynthesis" in window)) {
      onDone?.();
      return;
    }
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(said);
    const voiceLang = langOf(said);
    utterance.lang = voiceLang;
    const voice = pickVoice(synth.getVoices(), voiceLang);
    if (voice) utterance.voice = voice;
    utterance.rate = 1.04;
    utterance.onend = () => {
      setSpeaking(false);
      onDone?.();
    };
    utterance.onerror = () => setSpeaking(false);
    setSpeaking(true);
    synth.speak(utterance);
  }, []);

  // Leaving the chat stops the microphone and the voice.
  useEffect(
    () => () => {
      recognition.current?.abort();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    },
    [],
  );

  const setLang = useCallback((next: VoiceLang) => {
    setLangState(next);
    store(STORE.lang, next);
  }, []);
  const setSpeakOn = useCallback(
    (on: boolean) => {
      setSpeakState(on);
      store(STORE.speak, on ? "1" : "0");
      if (!on) hush();
    },
    [hush],
  );

  return {
    canListen,
    canSpeak,
    lang,
    setLang,
    speakOn,
    setSpeakOn,
    mic: canListen ? mic : "unsupported",
    speaking,
    listen,
    stopListening,
    speak,
    hush,
  };
}
