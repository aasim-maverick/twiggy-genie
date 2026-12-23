"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, messageOf } from "../lib/api";
import {
  downsample,
  encodeWav,
  inputIsDead,
  isSound,
  langOf,
  loudness,
  meterLevel,
  mixToMono,
  normalise,
  pickInput,
  pickVoice,
  realInputs,
  recognitionIsDead,
  silenceDetector,
  speakable,
  SYSTEM_INPUT,
  type AudioInput,
  type MicState,
  type VoiceEngine,
  type VoiceLang,
} from "../lib/voice";

/**
 * Voice ordering: speech in, speech out.
 *
 * Speech out is the browser's speech synthesis. Speech in has two engines:
 *
 *   browser  the browser's own speech recognition (Chrome, Edge, Safari).
 *            Free, words appear as you speak, and no audio reaches Twiggy.
 *   server   for browsers that cannot do that: Firefox has no recognition at
 *            all, and Brave has the API with no service behind it, so it
 *            starts and stops in the same instant. Here the page records until
 *            you stop talking, makes a small WAV file and posts it to
 *            /api/voice/transcribe, where Genie's language model writes down
 *            what was said. The recording is not stored.
 *
 * The engine is chosen automatically, and if the browser's own recognition
 * turns out to be dead it switches to recording by itself, in the same tap.
 *
 * Either way the result is only text. It is shown in the message box and then
 * sent like anything typed, so the turn policy and the confirmation gate treat
 * a spoken "yes" exactly as they treat a typed one.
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
const audioContextCtor = (): typeof AudioContext | null => {
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
};

/** How long a recording runs when it can only be ended by hand. */
const MANUAL_LIMIT_MS = 12_000;

const never = () => () => undefined;
/**
 * What this browser can do, as letters: "b" its own recognition is worth trying, "r" it can record,
 * "o" it can speak. Brave is known to have recognition that never works, so it gets no "b".
 * Empty on the server, so the first paint matches.
 */
const capabilities = () =>
  (recognitionCtor() && !("brave" in navigator) ? "b" : "") +
  (typeof navigator.mediaDevices?.getUserMedia === "function" && "MediaRecorder" in window && audioContextCtor()
    ? "r"
    : "") +
  ("speechSynthesis" in window ? "o" : "");

const STORE = {
  lang: "twiggy.voice.lang",
  speak: "twiggy.voice.speak",
  engine: "twiggy.voice.engine",
  input: "twiggy.voice.input",
};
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

/* ------------------------------ microphones ------------------------------ */

/** A recording that is all exact zeros for this many readings (a second) is an input with nothing behind it. */
const DEAD_AFTER_READINGS = 10;

const stopStream = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop();
};

/** Opens one microphone by id, or the system's default input when the id is null. */
const openInput = (id: string | null) =>
  navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      ...(id ? { deviceId: { exact: id } } : {}),
    },
  });

const listInputs = async (): Promise<AudioInput[]> => {
  try {
    return realInputs(await navigator.mediaDevices.enumerateDevices());
  } catch {
    return [];
  }
};

/**
 * Listens to each input for half a second and returns the first one with any sound on it at all
 * (null stands for the system's default input), or undefined when every one of them is silent.
 */
async function firstLiveInput(
  ids: ReadonlyArray<string | null>,
  AudioCtx: typeof AudioContext,
): Promise<string | null | undefined> {
  for (const id of ids) {
    let stream: MediaStream;
    try {
      stream = await openInput(id);
    } catch {
      continue;
    }
    const context = new AudioCtx();
    try {
      await context.resume().catch(() => undefined);
      if (context.state !== "running") continue; // cannot measure, so cannot vouch for it
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      const window_ = new Float32Array(analyser.fftSize);
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        analyser.getFloatTimeDomainData(window_);
        if (isSound(loudness(window_))) return id;
      }
    } finally {
      stopStream(stream);
      void context.close().catch(() => undefined);
    }
  }
  return undefined;
}

/** The microphone's loudness for the meter on the button, kept outside React state so ten readings a second redraw one ring, not the chat. */
export interface LevelMeter {
  get: () => number;
  subscribe: (listener: () => void) => () => void;
}
function createLevel(): LevelMeter & { set: (value: number) => void } {
  let current = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(value) {
      const rounded = Math.round(value * 20) / 20;
      if (rounded === current) return;
      current = rounded;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export interface VoiceHandlers {
  /** Words so far, while the user is still speaking (browser engine only). */
  onInterim: (text: string) => void;
  /** The finished sentence. */
  onFinal: (text: string) => void;
}

export interface Voice {
  canListen: boolean;
  canSpeak: boolean;
  /** Which engine turns speech into text here, or null when neither is possible. */
  engine: VoiceEngine | null;
  /** The language the microphone listens in. Hindi is transcribed in Devanagari. */
  lang: VoiceLang;
  setLang: (lang: VoiceLang) => void;
  /** Read Genie's replies aloud. */
  speakOn: boolean;
  setSpeakOn: (on: boolean) => void;
  mic: MicState;
  speaking: boolean;
  /** How loud the microphone is right now, 0 to 1, while recording (server engine only). */
  level: LevelMeter;
  /** The microphones to choose between. Known once the user has allowed the microphone; server engine only. */
  inputs: AudioInput[];
  /** The microphone in use: an id from `inputs`, or null for the system's default input. */
  inputId: string | null;
  setInput: (id: string | null) => void;
  /** Something the user should know about the last attempt ("did not hear anything"). */
  notice: string | null;
  clearNotice: () => void;
  listen: () => void;
  stopListening: () => void;
  /** Says `text` (cleaned up for the ear), then calls `onDone`. */
  speak: (text: string, onDone?: () => void) => void;
  hush: () => void;
}

export function useVoice(handlers: VoiceHandlers): Voice {
  const caps = useSyncExternalStore(never, capabilities, () => "");
  const canRecord = caps.includes("r");
  const canSpeak = caps.includes("o");

  const [lang, setLangState] = useState<VoiceLang>(() => (stored(STORE.lang) === "hi-IN" ? "hi-IN" : "en-IN"));
  const [speakOn, setSpeakState] = useState(() => stored(STORE.speak) === "1");
  /** Set once the browser's own recognition has been seen to fail here; remembered across visits. */
  const [useServer, setUseServer] = useState(() => stored(STORE.engine) === "server");
  const [mic, setMic] = useState<MicState>("idle");
  const [speaking, setSpeaking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [inputs, setInputs] = useState<AudioInput[]>([]);
  const [inputId, setInputId] = useState<string | null>(null);
  const [level] = useState(createLevel);

  const engine: VoiceEngine | null =
    caps.includes("b") && !(useServer && canRecord) ? "browser" : canRecord ? "server" : null;

  const recognition = useRef<Recognition | null>(null);
  const recording = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  const hush = useCallback(() => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  /* ---------------------------- engine: server ---------------------------- */

  // Recording restarts itself (on another microphone) and is started by the browser engine when that turns out
  // to be dead. Both go through this ref, which always holds the latest `record`.
  const recordLater = useRef<(attempt?: { input?: string | null; rescued?: boolean }) => Promise<void>>(null);

  const record = useCallback(
    async (attempt: { input?: string | null; rescued?: boolean } = {}) => {
      const AudioCtx = audioContextCtor();
      if (!AudioCtx) return;
      hush(); // never listen to our own voice
      recording.current?.cancel();

      const refuse = (err: unknown) => {
        const name = (err as { name?: string })?.name;
        const blocked = name === "NotAllowedError" || name === "SecurityError";
        setMic(blocked ? "denied" : "idle");
        setNotice(
          blocked
            ? "The microphone is blocked for this site. Allow it in the browser's site settings, then tap the mic again."
            : name === "NotFoundError"
              ? "No microphone was found on this device."
              : "The microphone could not be started.",
        );
      };

      // Which microphone: see pickInput. Before the user has allowed the microphone the browser hides the list.
      let known = await listInputs();
      let target = attempt.input !== undefined ? attempt.input : pickInput(stored(STORE.input), known);
      let stream: MediaStream;
      try {
        stream = await openInput(target);
      } catch (err) {
        if (target === null) return refuse(err);
        // The chosen microphone has been unplugged since: fall back to the system's choice.
        try {
          stream = await openInput(null);
          target = null;
        } catch (again) {
          return refuse(again);
        }
      }
      if (known.length === 0) {
        // First use: the names were hidden until a moment ago. Now that they are known, a lone microphone is opened by name.
        known = await listInputs();
        const lone = target === null ? pickInput(null, known) : null;
        if (lone) {
          try {
            const named = await openInput(lone);
            stopStream(stream);
            stream = named;
            target = lone;
          } catch {
            /* keep the stream we have */
          }
        }
      }
      setInputs(known);
      setInputId(target);
      const label = known.find((input) => input.id === target)?.label ?? "the system's default input";

      const context = new AudioCtx();
      await context.resume().catch(() => undefined);
      // Browsers keep audio processing suspended on a page nobody has interacted with. The recorder still
      // works then, but the loudness meter reads zero, so it cannot be trusted to say when the speaker stopped.
      const meterWorks = context.state === "running";
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      const window_ = new Float32Array(analyser.fftSize);

      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };

      const detector = silenceDetector(performance.now());
      const levels: number[] = [];
      let outcome: "send" | "nothing" | "dead" | "cancelled" | null = null;
      const finish = (how: "send" | "nothing" | "dead" | "cancelled") => {
        if (outcome !== null) return;
        // A recording in which nobody spoke is never uploaded (when the meter can tell).
        outcome = how === "send" && meterWorks && !detector.hasSpeech() ? "nothing" : how;
        clearInterval(meter);
        level.set(0);
        recording.current = null;
        if (recorder.state !== "inactive") recorder.stop();
      };
      // Ten times a second: is the speaker still talking? Without a working meter, the user's second tap
      // (or the time limit) ends the recording instead.
      const began = performance.now();
      const meter = setInterval(() => {
        if (!meterWorks) {
          if (performance.now() - began >= MANUAL_LIMIT_MS) finish("send");
          return;
        }
        analyser.getFloatTimeDomainData(window_);
        const loud = loudness(window_);
        level.set(meterLevel(loud));
        levels.push(loud);
        // A second of exact zeros is not a quiet room, it is an input with nothing behind it.
        if (levels.length === DEAD_AFTER_READINGS && inputIsDead(levels.slice(2))) return finish("dead");
        const verdict = detector.feed(loud, performance.now());
        if (verdict !== "keep-listening") finish(verdict === "finished" ? "send" : "nothing");
      }, 100);

      recorder.onstop = async () => {
        stopStream(stream);
        let handedOver = false;
        try {
          if (outcome === "cancelled") return;
          if (outcome === "dead") {
            // Nothing at all is coming from this input. Look for one that is alive, once, and carry on there.
            const others: Array<string | null> = known.map((input) => input.id).filter((id) => id !== target);
            if (target !== null) others.push(null);
            const alive = attempt.rescued ? undefined : await firstLiveInput(others, AudioCtx);
            if (alive === undefined) {
              setNotice(
                `No sound is reaching the browser from ${label}. It may be muted, or the system may be handing the browser the wrong input: check the input device in your system's sound settings.`,
              );
              return;
            }
            const name = known.find((input) => input.id === alive)?.label ?? "the system's default input";
            store(STORE.input, alive ?? SYSTEM_INPUT);
            setNotice(`No sound was coming from ${label}, so I am listening on ${name} instead. Go ahead.`);
            handedOver = true;
            void recordLater.current?.({ input: alive, rescued: true });
            return;
          }
          if (outcome !== "send") {
            setNotice(
              known.length > 1
                ? `I did not hear anything on ${label}. Tap the mic and try again, or pick another microphone below.`
                : "I did not hear anything. Tap the mic and try again.",
            );
            return;
          }
          setMic("transcribing");
          const blob = new Blob(chunks, { type: recorder.mimeType });
          const decoded = await context.decodeAudioData(await blob.arrayBuffer());
          const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
          const wav = encodeWav(normalise(downsample(mixToMono(channels), decoded.sampleRate)));
          const { text } = await api.transcribe(wav, lang);
          if (text) latest.current.onFinal(text);
          else setNotice("I could not make out any words. Try again, a little closer to the microphone.");
        } catch (err) {
          setNotice(messageOf(err));
        } finally {
          void context.close().catch(() => undefined);
          if (!handedOver) setMic("idle");
        }
      };

      recording.current = { stop: () => finish("send"), cancel: () => finish("cancelled") };
      recorder.start();
      setMic("listening");
    },
    [lang, hush, level],
  );

  // Where the microphone is already allowed, the list of microphones is known before the first tap.
  useEffect(() => {
    if (engine !== "server") return;
    let cancelled = false;
    void listInputs().then((known) => {
      if (cancelled || known.length === 0) return;
      setInputs(known);
      setInputId(pickInput(stored(STORE.input), known));
    });
    return () => {
      cancelled = true;
    };
  }, [engine]);

  useEffect(() => {
    recordLater.current = record;
  });

  /* ---------------------------- engine: browser --------------------------- */

  const recognise = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    hush();
    recognition.current?.abort();

    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false; // one sentence, then stop: an order is a turn, not a dictation
    rec.maxAlternatives = 1;
    const startedAt = performance.now();
    let heard = "";
    let sawWords = false;
    let error: string | null = null;
    rec.onstart = () => setMic("listening");
    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        if (result.isFinal) heard += result[0].transcript;
        else interim += result[0].transcript;
      }
      sawWords = true;
      latest.current.onInterim(`${heard}${interim}`.trim());
    };
    rec.onerror = (event) => {
      error = event.error;
    };
    rec.onend = () => {
      if (recognition.current === rec) recognition.current = null;
      const blocked = error === "not-allowed";
      setMic(blocked ? "denied" : "idle");
      const text = heard.trim();
      if (text) {
        latest.current.onFinal(text);
        return;
      }
      if (recognitionIsDead({ error, heardAnything: sawWords, elapsedMs: performance.now() - startedAt })) {
        // This browser has the API but nothing behind it. Remember that, and record instead, in the same tap.
        if (canRecord) {
          setUseServer(true);
          store(STORE.engine, "server");
          void recordLater.current?.();
        } else {
          setNotice("This browser's speech service cannot be reached. Voice typing works in Chrome, Edge and Safari.");
        }
        return;
      }
      if (blocked)
        setNotice(
          "The microphone is blocked for this site. Allow it in the browser's site settings, then tap the mic again.",
        );
      else if (error === "audio-capture") setNotice("No microphone was found on this device.");
      else if (error === "no-speech") setNotice("I did not hear anything. Tap the mic and try again.");
    };
    recognition.current = rec;
    try {
      rec.start();
    } catch {
      setMic("idle");
    }
  }, [lang, hush, canRecord]);

  const listen = useCallback(() => {
    setNotice(null);
    if (engine === "browser") recognise();
    else if (engine === "server") void record();
  }, [engine, recognise, record]);

  const stopListening = useCallback(() => {
    recognition.current?.stop();
    recording.current?.stop();
  }, []);

  /* -------------------------------- speech out ------------------------------- */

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
      recording.current?.cancel();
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
  const clearNotice = useCallback(() => setNotice(null), []);
  const setInput = useCallback((id: string | null) => {
    setInputId(id);
    store(STORE.input, id ?? SYSTEM_INPUT);
    setNotice(null);
  }, []);

  return {
    canListen: engine !== null,
    canSpeak,
    engine,
    lang,
    setLang,
    speakOn,
    setSpeakOn,
    mic: engine === null ? "unsupported" : mic,
    speaking,
    level,
    inputs: engine === "server" ? inputs : [],
    inputId,
    setInput,
    notice,
    clearNotice,
    listen,
    stopListening,
    speak,
    hush,
  };
}
