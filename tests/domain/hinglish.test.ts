import { beforeAll, describe, expect, it } from "vitest";
import {
  isAffirmative,
  isAskingForUsual,
  isExplicitOrderConfirmation,
  isHandingOver,
  isNegative,
} from "@/agent/policy";
import { canonicalHinglish, hasDevanagari, readRequest, romanize, searchCatalogue, type Catalogue } from "@/domain";
import { datasetCatalogue, viewer } from "../helpers/catalogue";

/**
 * Hindi in Devanagari is what a browser's Hindi speech recognition writes.
 * These tests check that the code-level rules read it the same way they read
 * Roman Hinglish: the same search, the same yes and no, the same budget.
 */

let catalogue: Catalogue;
beforeAll(async () => {
  catalogue = await datasetCatalogue();
});

describe("Devanagari to Roman", () => {
  it("leaves text without Devanagari exactly as it is", () => {
    expect(hasDevanagari("masala dosa")).toBe(false);
    expect(romanize("Masala Dosa, ₹343")).toBe("Masala Dosa, ₹343");
  });

  it("spells menu words the way the menu does", () => {
    expect(romanize("मसाला डोसा")).toBe("masala dosa");
    expect(romanize("पनीर बटर मसाला")).toBe("paneer butter masala");
    expect(romanize("चिकन बिरयानी")).toBe("chicken biryani");
    expect(romanize("गुलाब जामुन")).toBe("gulab jamun");
    expect(romanize("अंडा फ्राइड राइस")).toBe("egg fried rice");
  });

  it("transliterates words it has never seen, dropping the vowels Hindi does not say", () => {
    // Not in the lexicon: built letter by letter.
    expect(romanize("नमक")).toBe("namak"); // not "namaka"
    expect(romanize("लड़का")).toBe("larka"); // the middle "a" is silent
    expect(romanize("समोसा")).toBe("samosa");
    expect(romanize("कचौरी")).toBe("kachauri");
    expect(romanize("दही")).toBe("dahi"); // long vowel at the end is written single
    expect(romanize("मीठी")).toBe("meetha"); // lexicon wins where the everyday spelling differs
    expect(romanize("ज़ीरा")).toBe("zeera"); // the dot below changes the sound
    expect(romanize("मंगल")).toBe("mangal"); // nasal mark
  });

  it("converts Hindi digits and keeps everything that is not Devanagari", () => {
    expect(romanize("२५० के अंदर")).toBe("250 ke andar");
    expect(romanize("D0001 ऑर्डर कर दो!")).toBe("D0001 order kar do!");
  });
});

describe("Hinglish vocabulary and word order", () => {
  it("maps Hindi food words to the ones the menu uses", () => {
    expect(canonicalHinglish("murgh biryani")).toBe("chicken biryani");
    expect(canonicalHinglish("Anda fried CHAWAL")).toBe("egg fried rice");
  });

  it("moves Hindi postpositions in front, where the parser looks for them", () => {
    expect(canonicalHinglish("moongfali ke bina kuch meetha")).toBe("without peanut kuch meetha");
    expect(canonicalHinglish("paneer nahi chahiye")).toBe("no paneer");
    expect(canonicalHinglish("kam teekha khana")).toBe("not spicy khana");
    expect(canonicalHinglish("मूंगफली के बिना मिठाई")).toBe("without peanut mithai");
  });
});

describe("the search parser reads Hindi like Hinglish", () => {
  const signals = (text: string) => readRequest(catalogue, text);

  it("finds the same dishes for a request spoken in Hindi and typed in English", () => {
    const names = (query: string) =>
      searchCatalogue(catalogue, viewer("Bengaluru"), { query, limit: 25, dishesPerRestaurant: 25 })
        .restaurants.flatMap((h) => h.dishes.map((d) => d.dish.id))
        .sort();
    expect(names("मसाला डोसा").length).toBeGreaterThan(0);
    expect(names("मसाला डोसा")).toEqual(names("masala dosa"));
    expect(names("मुझे चिकन बिरयानी चाहिए")).toEqual(names("chicken biryani"));
  });

  it("reads constraints: budget, spice, diet, and things to avoid", () => {
    const r = searchCatalogue(catalogue, viewer("Mumbai"), { query: "मुझे 250 के अंदर कुछ तीखा वेज खाना चाहिए" });
    expect(r.interpretation.fromText).toMatchObject({ maxPrice: 250, minSpice: 3, diet: "veg" });
    expect(signals("२५० के अंदर कुछ मीठा").statedMaxPrice).toBe(250);

    const avoid = searchCatalogue(catalogue, viewer("Bengaluru"), { query: "मूंगफली के बिना कुछ मीठा" });
    expect(avoid.interpretation.avoidFromText).toEqual(["peanut"]);
    expect(avoid.interpretation.cuisines).toEqual(["Desserts"]);
    const roman = searchCatalogue(catalogue, viewer("Bengaluru"), { query: "anda nahi chahiye, kuch teekha" });
    expect(roman.interpretation.avoidFromText).toEqual(["egg"]);
  });

  it("tells a specific Hindi request from a vague one", () => {
    expect(signals("पनीर टिक्का").hasSpecifics).toBe(true);
    expect(signals("मुझे भूख लगी है").hasSpecifics).toBe(false);
    expect(signals("कुछ खाना चाहिए").hasSpecifics).toBe(false);
  });
});

describe("the turn policy reads Hindi yes and no", () => {
  it("accepts a clean yes in Devanagari, and a yes that names the order", () => {
    for (const yes of ["हाँ", "हां", "जी हाँ", "ठीक है", "हाँ कर दो", "हाँ जी कर दीजिए", "बिल्कुल"]) {
      expect(isAffirmative(yes), yes).toBe(true);
    }
    expect(isExplicitOrderConfirmation("हाँ, ऑर्डर कर दो")).toBe(true);
    expect(isExplicitOrderConfirmation("हाँ")).toBe(false);
  });

  it("does not take a qualified yes, or a different sentence, for a yes", () => {
    expect(isAffirmative("हाँ लेकिन दो कर दो")).toBe(false); // "yes but make it two"
    expect(isAffirmative("मसाला डोसा")).toBe(false);
    expect(isAffirmative("नहीं")).toBe(false);
  });

  it("reads no, the usual, and you choose", () => {
    for (const no of ["नहीं", "नहीं चाहिए", "रहने दो", "मत करो", "कैंसल"]) expect(isNegative(no), no).toBe(true);
    expect(isNegative("मूंगफली नहीं")).toBe(false); // "no peanuts" is a constraint, not a no
    expect(isAskingForUsual("वही फिर से")).toBe(true);
    expect(isAskingForUsual("दोबारा मंगवा दो")).toBe(true);
    expect(isHandingOver("आप ही बता दो")).toBe(true);
  });
});
