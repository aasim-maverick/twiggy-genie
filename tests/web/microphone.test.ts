import { describe, expect, it } from "vitest";
import {
  inputIsDead,
  isSound,
  meterLevel,
  normalise,
  pickInput,
  realInputs,
  silenceDetector,
  SPEECH_THRESHOLD_MAX,
  SPEECH_THRESHOLD_MIN,
  SYSTEM_INPUT,
} from "@/web/lib/voice";

/**
 * Choosing a microphone and telling speech from silence.
 *
 * These came out of a real failure: on the owner's Linux machine the browser's
 * "default" input was the playback monitor of a pair of Bluetooth headphones,
 * so the page recorded exact zeros, waited, and said "I did not hear anything".
 */

describe("which microphone to open", () => {
  const devices = [
    { kind: "audioinput", deviceId: "default", label: "Default" },
    { kind: "audioinput", deviceId: "communications", label: "Communications" },
    { kind: "audioinput", deviceId: "a1", label: "sof-hda-dsp Digital Microphone" },
    { kind: "audioinput", deviceId: "a1", label: "sof-hda-dsp Digital Microphone" },
    { kind: "audiooutput", deviceId: "o1", label: "Speakers" },
    { kind: "videoinput", deviceId: "v1", label: "Camera" },
  ];

  it("lists real microphones only: no aliases, no speakers, no duplicates", () => {
    expect(realInputs(devices)).toEqual([{ id: "a1", label: "sof-hda-dsp Digital Microphone" }]);
  });

  it("drops the USB id some browsers append to a name", () => {
    const [mic] = realInputs([{ kind: "audioinput", deviceId: "u", label: "Blue Yeti (046d:0ab7)" }]);
    expect(mic!.label).toBe("Blue Yeti");
  });

  it("is empty until the browser reveals names, which it does only after permission", () => {
    expect(realInputs([{ kind: "audioinput", deviceId: "", label: "" }])).toEqual([]);
  });

  it("opens a lone microphone by name instead of trusting the system's default", () => {
    expect(pickInput(null, [{ id: "a1", label: "Laptop" }])).toBe("a1");
  });

  it("respects the system's default when there are several and nobody has chosen", () => {
    const two = [
      { id: "a1", label: "Laptop" },
      { id: "a2", label: "Headset" },
    ];
    expect(pickInput(null, two)).toBeNull();
    expect(pickInput("a2", two)).toBe("a2");
  });

  it("forgets a chosen microphone that has been unplugged", () => {
    expect(pickInput("gone", [{ id: "a1", label: "Laptop" }])).toBe("a1");
    expect(
      pickInput("gone", [
        { id: "a1", label: "Laptop" },
        { id: "a2", label: "Headset" },
      ]),
    ).toBeNull();
  });

  it("does not second-guess someone who asked for the system's default", () => {
    expect(pickInput(SYSTEM_INPUT, [{ id: "a1", label: "Laptop" }])).toBeNull();
  });
});

describe("a dead input", () => {
  it("is one that reads exactly nothing for most of a second", () => {
    expect(inputIsDead(Array(8).fill(0))).toBe(true);
    expect(inputIsDead(Array(12).fill(1e-9))).toBe(true);
  });

  it("is not a quiet room: a live microphone always has some noise", () => {
    expect(inputIsDead(Array(8).fill(0.0002))).toBe(false);
    expect(inputIsDead([0, 0, 0, 0, 0, 0, 0, 0.0004])).toBe(false);
  });

  it("needs enough readings before it says so", () => {
    expect(inputIsDead([0, 0, 0])).toBe(false);
  });

  it("tells any sound at all from none", () => {
    expect(isSound(0)).toBe(false);
    expect(isSound(0.0002)).toBe(true);
  });
});

describe("hearing a quiet microphone", () => {
  it("counts speech that is well above the room, even when it is far below a fixed bar", () => {
    // The owner's laptop microphone: a room at about 0.001 and a voice that peaks near 0.01.
    const d = silenceDetector(0);
    for (let t = 100; t <= 900; t += 100) d.feed(0.001, t);
    expect(d.hasSpeech()).toBe(false);
    expect(d.threshold()).toBeCloseTo(SPEECH_THRESHOLD_MIN, 3);
    expect(d.feed(0.009, 1000)).toBe("keep-listening");
    expect(d.hasSpeech()).toBe(true);
    expect(d.feed(0.001, 1500)).toBe("keep-listening");
    expect(d.feed(0.001, 2400)).toBe("finished");
  });

  it("does not mistake a noisy room for speech, and never asks for more than the old fixed level", () => {
    const d = silenceDetector(0);
    for (let t = 100; t <= 7900; t += 100) expect(d.feed(0.01, t)).toBe("keep-listening");
    expect(d.hasSpeech()).toBe(false);
    expect(d.threshold()).toBe(SPEECH_THRESHOLD_MAX);
    expect(d.feed(0.01, 8000)).toBe("nothing-said");
  });

  it("is not fooled when the speaker starts before the room has been heard", () => {
    const d = silenceDetector(0);
    d.feed(0.012, 100); // already talking, quietly: the first reading is taken for the room
    expect(d.hasSpeech()).toBe(false);
    d.feed(0.0008, 400); // the first gap between words shows what the room really is
    d.feed(0.012, 500);
    expect(d.hasSpeech()).toBe(true);
  });

  it("still honours a fixed threshold when one is given", () => {
    const d = silenceDetector(0, { threshold: 0.05 });
    d.feed(0.001, 100);
    d.feed(0.03, 200);
    expect(d.hasSpeech()).toBe(false);
  });

  it("gives up on pure silence too", () => {
    const d = silenceDetector(0);
    expect(d.feed(0, 7900)).toBe("keep-listening");
    expect(d.feed(0, 8100)).toBe("nothing-said");
  });
});

describe("making a quiet recording loud enough to transcribe", () => {
  it("turns it up until its loudest moment is near full scale", () => {
    const out = normalise(Float32Array.from([0.01, -0.02, 0.005]));
    expect(Math.max(...out.map(Math.abs))).toBeCloseTo(0.48, 2); // gain is capped at 24
    const louder = normalise(Float32Array.from([0.1, -0.2, 0.05]));
    expect(Math.max(...louder.map(Math.abs))).toBeCloseTo(0.85, 2);
    expect(louder[0]! / louder[1]!).toBeCloseTo(-0.5, 5); // the shape is untouched
  });

  it("leaves a loud recording and a silent one alone", () => {
    const loud = Float32Array.from([0.9, -0.5]);
    expect(normalise(loud)).toBe(loud);
    const silent = new Float32Array(100);
    expect(normalise(silent)).toBe(silent);
  });
});

describe("the meter on the microphone button", () => {
  it("reads nothing for a quiet room and full for a loud voice, and never leaves 0 to 1", () => {
    expect(meterLevel(0)).toBe(0);
    expect(meterLevel(0.0008)).toBe(0);
    expect(meterLevel(1)).toBe(1);
    expect(meterLevel(0.5)).toBe(1);
  });

  it("rises with loudness, quickly at the quiet end, as hearing does", () => {
    const quiet = meterLevel(0.005);
    const normal = meterLevel(0.03);
    const loud = meterLevel(0.15);
    expect(quiet).toBeGreaterThan(0.2);
    expect(normal).toBeGreaterThan(quiet);
    expect(loud).toBeGreaterThan(normal);
    expect(loud).toBeLessThanOrEqual(1);
  });
});
