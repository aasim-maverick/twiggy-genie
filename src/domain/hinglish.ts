/**
 * Hindi and Hinglish, brought to one spelling.
 *
 * People ask for food in three ways: in English, in Hinglish (Hindi in Roman
 * letters: "kuch teekha khana 250 ke andar"), and in Hindi in Devanagari,
 * which is also what a browser's Hindi speech recognition writes down:
 * "मुझे 250 के अंदर कुछ तीखा खाना चाहिए".
 *
 * Every rule in this project that reads a request (the search parser, the
 * yes and no of the turn policy, the budget reader) is written against Roman
 * letters. So this file does one job, in code and before any of those rules
 * run: turn Hindi text into the Roman Hinglish they already understand. The
 * language model still sees the user's own words; this is only for the rules
 * that must not depend on a model.
 *
 * Two steps:
 *   1. `romanize`: Devanagari to Roman. Common words come from a small
 *      lexicon, spelled the way the menu spells them ("पनीर" is "paneer", not
 *      "panir"); everything else is transliterated letter by letter.
 *   2. `canonicalHinglish`: a few Roman Hinglish words to the English word the
 *      rules look for ("murgh" to "chicken", "X ke bina" to "without X").
 */

const DEVANAGARI = /[\u0900-\u097F]/;

export const hasDevanagari = (text: string): boolean => DEVANAGARI.test(text);

/**
 * Words whose everyday Roman spelling a letter-by-letter rule would miss, or
 * that are English words written in Devanagari by speech recognition
 * ("ऑर्डर", "चिकन"). Spelled as the dataset and the rest of the code spell them.
 */
const LEXICON: Record<string, string> = {
  // yes, no, and the small words around them
  हाँ: "haan",
  हां: "haan",
  हा: "haan",
  जी: "ji",
  नहीं: "nahi",
  नही: "nahi",
  ना: "na",
  मत: "mat",
  ठीक: "theek",
  है: "hai",
  हैं: "hain",
  हूँ: "hoon",
  हूं: "hoon",
  कर: "kar",
  करो: "karo",
  करना: "karna",
  करें: "karein",
  करदो: "kar do",
  दो: "do",
  दे: "de",
  दीजिए: "dijiye",
  देना: "dena",
  रहने: "rehne",
  बिल्कुल: "bilkul",
  बिलकुल: "bilkul",
  ज़रूर: "zaroor",
  जरूर: "zaroor",
  चलेगा: "chalega",
  वही: "wahi",
  फिर: "phir",
  से: "se",
  दोबारा: "dobara",
  पहले: "pehle",
  जैसा: "jaisa",
  हमेशा: "hamesha",
  // ordering
  ऑर्डर: "order",
  आर्डर: "order",
  ओर्डर: "order",
  ऑडर: "order",
  सजेस्ट: "suggest",
  सजेशन: "suggestion",
  रेकमेंड: "recommend",
  अच्छा: "achha",
  कैंसल: "cancel",
  कैंसिल: "cancel",
  रद्द: "cancel",
  प्लीज़: "please",
  प्लीज: "please",
  कन्फर्म: "confirm",
  कंफर्म: "confirm",
  बिल: "bill",
  कार्ट: "cart",
  ट्रैक: "track",
  मंगवा: "mangwa",
  मंगा: "mangwa",
  मँगवा: "mangwa",
  दिखाओ: "dikhao",
  बताओ: "batao",
  कहाँ: "kahan",
  कहां: "kahan",
  कब: "kab",
  याद: "yaad",
  रखो: "rakho",
  रखना: "rakhna",
  पसंद: "pasand",
  // wanting food
  आप: "aap",
  तुम: "tum",
  ही: "hi",
  मुझे: "mujhe",
  मेरा: "mera",
  मेरी: "meri",
  मेरे: "mere",
  कुछ: "kuch",
  चाहिए: "chahiye",
  चाहिये: "chahiye",
  खाना: "khana",
  खाने: "khane",
  भूख: "bhook",
  लगी: "lagi",
  लिए: "liye",
  वाला: "wala",
  वाली: "wali",
  और: "aur",
  या: "ya",
  भी: "bhi",
  का: "ka",
  की: "ki",
  के: "ke",
  को: "ko",
  में: "mein",
  पर: "par",
  // constraints
  तीखा: "teekha",
  तीखी: "teekha",
  मसालेदार: "spicy",
  मीठा: "meetha",
  मीठी: "meetha",
  सस्ता: "sasta",
  सस्ती: "sasta",
  हल्का: "halka",
  बिना: "bina",
  अंदर: "andar",
  तक: "tak",
  कम: "kam",
  ज़्यादा: "zyada",
  ज्यादा: "zyada",
  बहुत: "bahut",
  जल्दी: "jaldi",
  मिनट: "minute",
  रुपये: "rupees",
  रुपए: "rupees",
  रुपय: "rupees",
  रुपया: "rupees",
  वेज: "veg",
  शाकाहारी: "vegetarian",
  नॉन: "non",
  नॉनवेज: "nonveg",
  जैन: "jain",
  एलर्जी: "allergy",
  // numbers people say with food
  एक: "ek",
  तीन: "teen",
  चार: "char",
  पांच: "paanch",
  पाँच: "paanch",
  // what is on the menu
  चिकन: "chicken",
  मटन: "mutton",
  पनीर: "paneer",
  बिरयानी: "biryani",
  बिरियानी: "biryani",
  डोसा: "dosa",
  दोसा: "dosa",
  मसाला: "masala",
  मैसूर: "mysore",
  इडली: "idli",
  सांभर: "sambar",
  सांबर: "sambar",
  वड़ा: "vada",
  वडा: "vada",
  मेदु: "medu",
  पाव: "pav",
  भाजी: "bhaji",
  पूरी: "puri",
  पानी: "pani",
  भेल: "bhel",
  छोले: "chole",
  भटूरे: "bhature",
  दाल: "dal",
  मखनी: "makhani",
  जीरा: "jeera",
  राइस: "rice",
  चावल: "rice",
  लेमन: "lemon",
  पराठा: "paratha",
  आलू: "aloo",
  बटर: "butter",
  कड़ाई: "kadai",
  कढ़ाई: "kadai",
  टिक्का: "tikka",
  सलाद: "salad",
  गुलाब: "gulab",
  जामुन: "jamun",
  रसमलाई: "rasmalai",
  चिक्की: "chikki",
  मूंगफली: "peanut",
  मूँगफली: "peanut",
  ब्राउनी: "brownie",
  चॉकलेट: "chocolate",
  कस्टर्ड: "custard",
  फ्रूट: "fruit",
  नूडल्स: "noodles",
  हक्का: "hakka",
  मंचूरियन: "manchurian",
  फ्राइड: "fried",
  शेज़वान: "schezwan",
  अंडा: "egg",
  अंडे: "egg",
  मछली: "fish",
  फिश: "fish",
  फ्राई: "fry",
  झींगा: "prawn",
  प्रॉन: "prawn",
  करी: "curry",
  थाली: "thali",
  खिचड़ी: "khichdi",
  उपमा: "upma",
  रवा: "rava",
  दाबेली: "dabeli",
  चाट: "chaat",
  रोल: "roll",
  काठी: "kathi",
  रोगन: "rogan",
  जोश: "josh",
  चाइनीज़: "chinese",
  चाइनीज: "chinese",
  मिठाई: "mithai",
  नाश्ता: "breakfast",
  दूध: "milk",
  साउथ: "south",
  नॉर्थ: "north",
  इंडियन: "indian",
};

const CONSONANTS: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "ng",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "ny",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  क़: "q",
  ख़: "kh",
  ग़: "g",
  ज़: "z",
  ड़: "r",
  ढ़: "rh",
  फ़: "f",
};
/** Consonants that change sound with a dot below (nukta) when the dot arrives as a separate character. */
const WITH_NUKTA: Record<string, string> = { क: "q", ख: "kh", ग: "g", ज: "z", ड: "r", ढ: "rh", फ: "f" };

const VOWELS: Record<string, string> = {
  अ: "a",
  आ: "a",
  इ: "i",
  ई: "ee",
  उ: "u",
  ऊ: "oo",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऋ: "ri",
  ऑ: "o",
  ऍ: "e",
};
const MATRAS: Record<string, string> = {
  "ा": "a",
  "ि": "i",
  "ी": "ee",
  "ु": "u",
  "ू": "oo",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ृ": "ri",
  "ॉ": "o",
  "ॅ": "e",
};
const VIRAMA = "्";
const NUKTA = "़";
const NASALS = new Set(["ं", "ँ"]);
const DIGITS = "०१२३४५६७८९";

interface Unit {
  consonant: string;
  /** null: the unwritten "a" every consonant carries. "": none (a conjunct, or dropped). */
  vowel: string | null;
  nasal: boolean;
}

/**
 * One Devanagari word, letter by letter.
 *
 * Hindi does not write every vowel it says, and does not say every vowel it
 * writes: each consonant carries a silent-or-not "a". Two rules cover almost
 * all of it: the "a" at the end of a word is dropped (नमक is "namak", not
 * "namaka"), and so is one sitting between a vowel and a consonant that has
 * its own vowel (बिरयानी is "biryani", not "birayani").
 */
function transliterateWord(word: string): string {
  const units: Unit[] = [];
  const chars = [...word];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (CONSONANTS[ch] !== undefined) {
      let sound = CONSONANTS[ch]!;
      if (chars[i + 1] === NUKTA) {
        sound = WITH_NUKTA[ch] ?? sound;
        i++;
      }
      units.push({ consonant: sound, vowel: null, nasal: false });
    } else if (VOWELS[ch] !== undefined) {
      units.push({ consonant: "", vowel: VOWELS[ch]!, nasal: false });
    } else if (MATRAS[ch] !== undefined) {
      const last = units.at(-1);
      if (last) last.vowel = MATRAS[ch]!;
    } else if (ch === VIRAMA) {
      const last = units.at(-1);
      if (last) last.vowel = "";
    } else if (NASALS.has(ch)) {
      const last = units.at(-1);
      if (last) last.nasal = true;
    }
    // anything else (visarga, signs) carries no sound worth spelling
  }
  if (units.length === 0) return "";

  const inherent = (u: Unit | undefined) => u !== undefined && u.vowel === null;
  const voiced = (u: Unit | undefined) => u !== undefined && u.vowel !== "";
  // Word-final "a" is silent, unless the word is a single consonant ("न" is "na").
  if (units.length > 1 && inherent(units.at(-1)) && !units.at(-1)!.nasal) units.at(-1)!.vowel = "";
  // Right to left: an inherent "a" between a voiced syllable and a consonant with its own vowel is silent.
  for (let i = units.length - 2; i >= 1; i--) {
    if (inherent(units[i]) && !units[i]!.nasal && voiced(units[i + 1]) && voiced(units[i - 1])) units[i]!.vowel = "";
  }

  return units
    .map((u, i) => {
      let vowel = u.vowel ?? "a";
      // Long vowels are written double inside a word and single at its end: "paneer", but "biryani".
      if (i === units.length - 1 && !u.nasal) vowel = vowel === "ee" ? "i" : vowel === "oo" ? "u" : vowel;
      return u.consonant + vowel + (u.nasal ? "n" : "");
    })
    .join("");
}

/**
 * Devanagari text in Roman letters. Text with no Devanagari in it is returned
 * untouched, so calling this on every message costs one regular-expression test.
 */
export function romanize(text: string): string {
  if (!hasDevanagari(text)) return text;
  return text
    .replace(/[०-९]/g, (d) => String(DIGITS.indexOf(d)))
    .replace(/।/g, ". ")
    .replace(/[\u0900-\u097F]+/g, (word) => LEXICON[word] ?? transliterateWord(word));
}

/** Roman Hinglish words the rules do not know, mapped to the English ones they do. */
const HINGLISH_WORDS: Record<string, string> = {
  murgh: "chicken",
  murga: "chicken",
  murgi: "chicken",
  anda: "egg",
  ande: "egg",
  chawal: "rice",
  machli: "fish",
  machhi: "fish",
  machhli: "fish",
  jhinga: "prawn",
  kekda: "crab",
  moongfali: "peanut",
  mungfali: "peanut",
  moongphali: "peanut",
  shakahari: "vegetarian",
  nashta: "breakfast",
  mirchi: "spicy",
  chatpata: "spicy",
  masaledar: "spicy",
  halka: "light",
  rupaye: "rupees",
  rupay: "rupees",
  rupaiye: "rupees",
};

/**
 * Hindi word order to the English word order the parser reads, for the few
 * constructions that matter to a food order. Hindi puts the marker after the
 * thing ("peanut ke bina", "paneer nahi chahiye"); the parser expects it in
 * front ("without peanut", "no paneer").
 */
const REORDERINGS: ReadonlyArray<[RegExp, string]> = [
  [/\b([a-z]+) ke bina\b/g, "without $1"],
  [/\bbina ([a-z]+) (?:ke|ka|ki)\b/g, "without $1"],
  [/\bbina\b/g, "without"],
  [/\b([a-z]+) (?:nahi|nahin|mat) (?:chahiye|dalna|daalna|dena)\b/g, "no $1"],
  [/\b([a-z]+) se allergy\b/g, "allergic to $1"],
  [/\bkam (teekha|tikha|spicy)\b/g, "not spicy"],
  [/\bzyada (teekha|tikha|spicy)\b/g, "very spicy"],
  [/\bjaldi\b/g, "fast"],
];

/**
 * Everything the code-level rules need done to a message before they read it:
 * Devanagari to Roman, then Hinglish vocabulary and word order to what the
 * parser expects. Lower-cased. English text passes through unchanged apart
 * from the case.
 */
export function canonicalHinglish(text: string): string {
  let out = romanize(text).toLowerCase();
  out = out.replace(/[a-z]+/g, (word) => HINGLISH_WORDS[word] ?? word);
  for (const [pattern, replacement] of REORDERINGS) out = out.replace(pattern, replacement);
  return out;
}
