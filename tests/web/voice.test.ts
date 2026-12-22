import { describe, expect, it } from "vitest";
import { langOf, pickVoice, speakable } from "@/web/lib/voice";

describe("what is read aloud", () => {
  it("says the sentence, not the punctuation", () => {
    expect(
      speakable(
        "**Mysore Masala Dosa** from `Chaat Hub 1` comes to ₹686, arriving in about 49 mins. Shall I place it?",
      ),
    ).toBe("Mysore Masala Dosa from Chaat Hub 1 comes to 686 rupees, arriving in about 49 minutes. Shall I place it?");
  });

  it("leaves out ids, and reads money and quantities naturally", () => {
    expect(speakable("Your order ord_bDutSbA0ZTM_hKBz is placed: 2 × Idli Sambar [D0005] for ₹1,234.")).toBe(
      "Your order is placed: 2 Idli Sambar for 1234 rupees.",
    );
    expect(speakable("Added dish D0001 (R001).")).toBe("Added dish.");
  });

  it("turns a list into sentences", () => {
    expect(speakable("Options:\n- Pani Puri, ₹136\n- Pav Bhaji, ₹114")).toBe(
      "Options: Pani Puri, 136 rupees. Pav Bhaji, 114 rupees",
    );
  });

  it("turns drawn separators into pauses", () => {
    expect(speakable("Kadai Paneer (Regular) - Tadka Cafe 73 | ₹272 | 27 मिनट में")).toBe(
      "Kadai Paneer (Regular), Tadka Cafe 73, 272 रुपये, 27 मिनट में",
    );
  });

  it("stops a long answer at the end of a sentence", () => {
    const long = `${"This is one sentence about food. ".repeat(30)}`.trim();
    const said = speakable(long);
    expect(said.length).toBeLessThanOrEqual(421);
    expect(said.endsWith(".")).toBe(true);
    expect(said.endsWith("food.")).toBe(true);
  });

  it("reads Hindi with Hindi words for money", () => {
    expect(langOf("आपका ऑर्डर हो गया")).toBe("hi-IN");
    expect(langOf("Aapka order ho gaya")).toBe("en-IN");
    expect(speakable("Mysore Masala Dosa, ₹343। ऑर्डर कर दूँ?")).toBe("Mysore Masala Dosa, 343 रुपये। ऑर्डर कर दूँ?");
  });
});

describe("choosing a voice", () => {
  const voices = [
    { name: "Samantha", lang: "en-US", localService: true, default: true },
    { name: "Daniel", lang: "en-GB", localService: true },
    { name: "Rishi", lang: "en-IN", localService: true },
    { name: "Google हिन्दी", lang: "hi-IN" },
    { name: "Lekha", lang: "hi_IN", localService: true },
  ];

  it("prefers the Indian locale, then the same language, then nothing", () => {
    expect(pickVoice(voices, "en-IN")?.name).toBe("Rishi");
    expect(pickVoice(voices, "hi-IN")?.name).toBe("Google हिन्दी");
    expect(pickVoice(voices.slice(0, 2), "en-IN")?.name).toBe("Samantha");
    expect(pickVoice(voices.slice(0, 2), "hi-IN")).toBeNull();
    expect(pickVoice([], "en-IN")).toBeNull();
  });

  it("accepts locales written with an underscore", () => {
    expect(pickVoice([voices[4]!], "hi-IN")?.name).toBe("Lekha");
  });
});
