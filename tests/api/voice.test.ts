import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readWav, transcribe } from "@/services/transcribe";
import { downsample, encodeWav, loudness, mixToMono, recognitionIsDead, silenceDetector } from "@/web/lib/voice";
import { createTestApi, evalSession, type TestApi } from "../helpers/api";

/**
 * Speech to text for browsers without their own recognition: the browser-side
 * helpers that make the recording, and the endpoint that transcribes it.
 * The transcriber is injected, so no model is called.
 */

/** `seconds` of a 220 Hz tone at the given rate: something that is clearly not silence. */
const tone = (seconds: number, rate = 16_000, amplitude = 0.4) =>
  Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, i) => amplitude * Math.sin((2 * Math.PI * 220 * i) / rate),
  );

describe("making the recording (browser side)", () => {
  it("writes a WAV file the server reads back as 16 kHz mono 16-bit", () => {
    const wav = encodeWav(tone(2));
    expect(wav.length).toBe(44 + 2 * 16_000 * 2);
    expect(readWav(wav)).toEqual({ sampleRate: 16_000, channels: 1, bitsPerSample: 16, seconds: 2 });
    // Samples outside -1..1 are clipped, not wrapped round into noise.
    const loud = encodeWav(Float32Array.from([2, -2, 0]));
    const view = new DataView(loud.buffer);
    expect([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)]).toEqual([32767, -32768, 0]);
  });

  it("brings a 48 kHz recording down to 16 kHz, keeping its length in seconds and its loudness", () => {
    const high = tone(1, 48_000);
    const low = downsample(high, 48_000);
    expect(low.length).toBe(16_000);
    expect(loudness(low)).toBeCloseTo(loudness(high), 1);
    expect(downsample(low, 16_000)).toBe(low); // already there
  });

  it("mixes stereo to mono", () => {
    const left = Float32Array.from([1, 1, 0]);
    const right = Float32Array.from([0, 1, 0]);
    expect([...mixToMono([left, right])]).toEqual([0.5, 1, 0]);
    expect(mixToMono([left])).toBe(left);
  });

  it("stops listening a moment after the speaker does", () => {
    const d = silenceDetector(0);
    expect(d.feed(0.001, 500)).toBe("keep-listening"); // room noise before speaking
    expect(d.hasSpeech()).toBe(false);
    expect(d.feed(0.2, 1000)).toBe("keep-listening"); // speaking
    expect(d.feed(0.15, 2500)).toBe("keep-listening");
    expect(d.feed(0.002, 3000)).toBe("keep-listening"); // a pause between words
    expect(d.feed(0.002, 3700)).toBe("keep-listening");
    expect(d.feed(0.002, 3900)).toBe("finished"); // 1.4 s of quiet
    expect(d.hasSpeech()).toBe(true);
  });

  it("gives up when nobody speaks, and never records for ever", () => {
    const quiet = silenceDetector(0);
    expect(quiet.feed(0.001, 7900)).toBe("keep-listening");
    expect(quiet.feed(0.001, 8100)).toBe("nothing-said");
    const chatty = silenceDetector(0);
    for (let t = 100; t < 20_000; t += 100) expect(chatty.feed(0.3, t)).toBe("keep-listening");
    expect(chatty.feed(0.3, 20_000)).toBe("finished");
  });

  it("tells a browser whose recognition is dead from one that just heard nothing", () => {
    // Brave: the API exists, and ends at once with no words and no error.
    expect(recognitionIsDead({ error: null, heardAnything: false, elapsedMs: 80 })).toBe(true);
    expect(recognitionIsDead({ error: "network", heardAnything: false, elapsedMs: 3000 })).toBe(true);
    expect(recognitionIsDead({ error: "service-not-allowed", heardAnything: false, elapsedMs: 10 })).toBe(true);
    // Ordinary outcomes: silence, a refused permission, the user stopping it, or words.
    expect(recognitionIsDead({ error: "no-speech", heardAnything: false, elapsedMs: 7000 })).toBe(false);
    expect(recognitionIsDead({ error: "not-allowed", heardAnything: false, elapsedMs: 50 })).toBe(false);
    expect(recognitionIsDead({ error: "aborted", heardAnything: false, elapsedMs: 200 })).toBe(false);
    expect(recognitionIsDead({ error: null, heardAnything: true, elapsedMs: 300 })).toBe(false);
    expect(recognitionIsDead({ error: null, heardAnything: false, elapsedMs: 6000 })).toBe(false);
  });
});

describe("reading an upload (server side)", () => {
  it("rejects what is not a PCM WAV", () => {
    expect(readWav(new Uint8Array(10))).toBeNull();
    expect(readWav(new TextEncoder().encode("this is certainly not audio, however long it is made to be"))).toBeNull();
    const notPcm = encodeWav(tone(1));
    new DataView(notPcm.buffer).setUint16(20, 3, true); // float format
    expect(readWav(notPcm)).toBeNull();
  });

  it("skips chunks it does not know and finds the data", () => {
    const wav = encodeWav(tone(1));
    // Insert a LIST chunk between the format and the data, as many encoders do.
    const extra = new Uint8Array([0x4c, 0x49, 0x53, 0x54, 4, 0, 0, 0, 1, 2, 3, 4]);
    const withList = new Uint8Array(wav.length + extra.length);
    withList.set(wav.subarray(0, 36), 0);
    withList.set(extra, 36);
    withList.set(wav.subarray(36), 36 + extra.length);
    expect(readWav(withList)).toMatchObject({ sampleRate: 16_000, seconds: 1 });
  });
});

describe("transcribing", () => {
  const says = (text: string) => async () => text;

  it("returns the words, tidied", async () => {
    expect(await transcribe(encodeWav(tone(2)), "en-IN", says('  "Add two masala dosas\n to my cart."  '))).toEqual({
      text: "Add two masala dosas to my cart.",
      lang: "en-IN",
      seconds: 2,
    });
  });

  it("does not bother the model with a recording too short to hold a word", async () => {
    let called = false;
    const out = await transcribe(encodeWav(tone(0.1)), "hi-IN", async () => {
      called = true;
      return "x";
    });
    expect(out.text).toBe("");
    expect(called).toBe(false);
  });

  it("refuses empty, oversized, over-long and non-audio uploads before any model call", async () => {
    const never = async () => {
      throw new Error("the model must not be called");
    };
    await expect(transcribe(new Uint8Array(0), "en-IN", never)).rejects.toMatchObject({
      code: "EMPTY_AUDIO",
      status: 400,
    });
    await expect(transcribe(new Uint8Array(1_000_001), "en-IN", never)).rejects.toMatchObject({
      code: "AUDIO_TOO_LARGE",
      status: 413,
    });
    await expect(transcribe(new TextEncoder().encode("x".repeat(100)), "en-IN", never)).rejects.toMatchObject({
      code: "UNSUPPORTED_AUDIO",
    });
    // 40 seconds at 8 kHz fits the byte limit but not the time limit.
    await expect(transcribe(encodeWav(tone(40, 8000), 8000), "en-IN", never)).rejects.toMatchObject({
      code: "AUDIO_TOO_LARGE",
    });
  });

  it("turns a model failure into one clear, retryable error", async () => {
    const down = async () => {
      throw new Error("429 quota exceeded");
    };
    await expect(transcribe(encodeWav(tone(1)), "en-IN", down)).rejects.toMatchObject({
      code: "TRANSCRIPTION_FAILED",
      status: 503,
    });
  });
});

describe("POST /api/voice/transcribe", () => {
  let api: TestApi;
  const heard: Array<{ bytes: number; lang: string }> = [];
  beforeAll(async () => {
    api = await createTestApi({
      transcriber: async (wav, lang) => {
        heard.push({ bytes: wav.length, lang });
        return lang === "hi-IN" ? "हाँ, ऑर्डर कर दो" : "yes place it";
      },
    });
  });
  afterAll(async () => {
    await api.close();
  });

  const post = (token: string | null, body: Uint8Array, query = "") =>
    api.call("POST", `/api/voice/transcribe${query}`, {
      bearer: token ?? undefined,
      headers: { "content-type": "audio/wav" },
      body: body as unknown as string,
    });

  it("returns the transcript for a signed-in user, in the language asked for", async () => {
    const { token } = await evalSession(api);
    const wav = encodeWav(tone(1.5));
    const en = await post(token, wav);
    expect(en.status).toBe(200);
    expect(await en.json()).toEqual({ text: "yes place it", lang: "en-IN", seconds: 1.5 });
    const hi = await post(token, wav, "?lang=hi-IN");
    expect(await hi.json()).toMatchObject({ text: "हाँ, ऑर्डर कर दो", lang: "hi-IN" });
    expect(heard).toEqual([
      { bytes: wav.length, lang: "en-IN" },
      { bytes: wav.length, lang: "hi-IN" },
    ]);
  });

  it("only transcribes: nothing is ordered, added or stored by this call", async () => {
    const s = await evalSession(api);
    await s.post("/api/cart/items", { dish_id: "D0001" });
    await s.post("/api/orders/preview", {});
    // The recording "says" yes place it. It is only text until the user sends it to the chat.
    await post(s.token, encodeWav(tone(1)));
    expect(((await (await s.get("/api/orders")).json()) as { orders: unknown[] }).orders).toEqual([]);
    expect(((await (await s.get("/api/chats")).json()) as { chats: unknown[] }).chats).toEqual([]);
  });

  it("needs a signed-in user and a real recording", async () => {
    expect((await post(null, encodeWav(tone(1)))).status).toBe(401);
    const { token } = await evalSession(api);
    const junk = await post(
      token,
      new TextEncoder().encode("not audio at all, just some text pretending to be a file"),
    );
    expect(junk.status).toBe(400);
    expect(((await junk.json()) as { error: { code: string } }).error.code).toBe("UNSUPPORTED_AUDIO");
  });

  it("limits how many recordings a user can send a minute", async () => {
    const { token } = await evalSession(api);
    const wav = encodeWav(tone(0.5));
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) statuses.push((await post(token, wav)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(statuses.slice(-2)).toEqual([429, 429]);
  });
});
