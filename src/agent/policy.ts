/**
 * Genie's turn policy: ask, act or confirm?
 *
 * This file answers the walkthrough question "how does your agent decide to
 * ask versus act", and the answer is: it does not, this code does.
 *
 * Before the model sees a user message, `planTurn` looks at a handful of plain
 * facts (is an order preview waiting for a yes? does the message name anything
 * or state any constraint? is there anything "it" could refer to? did we
 * already ask a question?) and picks one of three modes. The mode is then
 * ENFORCED, not suggested: it decides which tools the model is even shown.
 *
 *   clarify  no tools at all. The model can only ask one short question.
 *   confirm  place_order is unlocked, for the previewed order only.
 *   act      every tool works except place_order, which refuses.
 *
 * So the model chooses the words and which dish to suggest; it never chooses
 * whether it is allowed to spend the user's money or whether to act on a
 * request that says nothing. Pure functions, no IO: every rule is unit-tested.
 */

import { romanize } from "@/domain/hinglish";

export type TurnMode = "clarify" | "confirm" | "act";

export type PlanCode =
  | "CONFIRMED" // clean yes to a waiting preview
  | "CONFIRMED_AGAIN" // second yes to an order that needed two
  | "DECLINED" // clean no to a waiting preview
  | "YES_TO_SOMETHING_ELSE" // a bare yes, but the preview is not what Genie last showed
  | "NOTHING_TO_REFER_TO" // "make it two" with an empty cart and no context
  | "NO_SPECIFICS" // "something nice": nothing to search for
  | "QUESTION_ALREADY_ASKED" // would have asked, but one question is the budget
  | "FOLLOW_UP" // nothing new named, but it answers what Genie just showed
  | "YOUR_CHOICE" // "you choose": the user handed the decision to Genie
  | "OFFER_USUAL" // vague request from someone with an order history: ask "your usual, or something else?"
  | "USUAL" // "the usual", "same as last time", or yes to that offer: refill the cart from memory
  | "SUGGEST" // "what's good?": offer ideas from the time of day and the weather
  | "ACTIONABLE"; // everything else

export interface PendingPreview {
  id: string;
  total: number;
  /** The order needs a second yes (above Rs 2,000 or over budget). */
  needsSecondConfirmation: boolean;
  /** Set once a first place_order attempt was refused and the user was asked again. */
  reconfirmationCode: string | null;
}

export interface TurnSignals {
  text: string;
  /** A preview of the current cart that is still valid, or null. */
  pendingPreview: PendingPreview | null;
  cartEmpty: boolean;
  hasPastOrders: boolean;
  /** From the search reader: the text names a dish, cuisine or restaurant, or states a constraint. */
  hasSpecifics: boolean;
  /** The previous assistant turn was a clarifying question. */
  previousTurnWasQuestion: boolean;
  /** The previous assistant turn showed something (options, a cart, an order) that "it" or "that one" could mean. */
  previousTurnShowedSomething: boolean;
  /**
   * The previous assistant turn presented the waiting preview (or asked for the
   * second confirmation of it). Only then does a bare "yes" mean "place it".
   */
  previewJustPresented: boolean;
  /**
   * What "the usual" would mean for this user today, from their order history: a basket that can still be
   * ordered, described in words, and whether it is a real usual (ordered at least twice) or just the last order.
   * Null when there is no history or none of it can be ordered now.
   */
  repeatable?: { label: string; kind: "usual" | "last_order" } | null;
  /** The previous assistant turn asked "your usual, or something else?". */
  previousTurnOfferedUsual?: boolean;
}

export interface TurnPlan {
  mode: TurnMode;
  code: PlanCode;
  /** One sentence for the tool trace and the logs: why this mode. */
  reason: string;
  /** Whether place_order may run this turn. True only in confirm mode. */
  allowPlaceOrder: boolean;
  /** Extra instruction for the model, for this turn only. */
  directive: string;
}

/* -------------------------------------------------------------------------- */
/* Reading short replies                                                       */
/* -------------------------------------------------------------------------- */

const words = (text: string) =>
  romanize(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

/** Words that on their own mean yes, in English and Hinglish. */
const YES = new Set([
  "yes",
  "yep",
  "yeah",
  "yup",
  "ya",
  "y",
  "ok",
  "okay",
  "k",
  "sure",
  "confirm",
  "confirmed",
  "proceed",
  "haan",
  "han",
  "ha",
  "haanji",
  "hanji",
  "ji",
  "bilkul",
  "done",
  "absolutely",
  "definitely",
  "correct",
  "right",
  "perfect",
  "theek",
  "thik",
  "chalega",
  "zaroor",
]);
/** Phrases that mean yes. */
const YES_PHRASES = [
  "go ahead",
  "place it",
  "place the order",
  "place order",
  "order it",
  "do it",
  "book it",
  "kar do",
  "kar de",
  "karo",
  "order kar do",
  "sounds good",
  "looks good",
  "that works",
  "let's do it",
  "lets do it",
  "go for it",
];
/** Harmless words that may surround a yes. */
const FILLER = new Set([
  "please",
  "pls",
  "plz",
  "thanks",
  "thank",
  "you",
  "yaar",
  "bhai",
  "genie",
  "it",
  "the",
  "order",
  "that",
  "this",
  "is",
  "hai",
  "now",
  "great",
  "good",
  "fine",
  "i",
  // The natural answer to "are you sure?": "yes, I am sure", "I'm sure, place it".
  // "I am not sure" still fails, because "not" is checked first.
  "am",
  "i'm",
  "im",
  "and",
  "then",
  "to",
  "go",
  "ahead",
  "place",
  "do",
  "kar",
  "de",
  "karo",
  "sounds",
  "looks",
  "works",
  "let's",
  "lets",
  "for",
  "book",
  "with",
  "my",
  // Hindi politeness around a yes: "haan ji kar dijiye", "theek hai abhi kar do"
  "dijiye",
  "kijiye",
  "dena",
  "abhi",
  "ab",
]);
/** Any of these means the reply is not a clean yes, whatever else it says. */
const NOT_YES = new Set([
  "no",
  "not",
  "don't",
  "dont",
  "nahi",
  "nahin",
  "mat",
  "na",
  "cancel",
  "stop",
  "wait",
  "but",
  "instead",
  "change",
  "remove",
  "add",
  "swap",
  "replace",
  "make",
  "more",
  "less",
  "another",
  "different",
  "except",
  "without",
  "only",
  "also",
  "actually",
  "hold",
  "why",
  "what",
  "how",
  "which",
  "where",
  "when",
  "can",
  "could",
]);
const NO = new Set(["no", "nope", "nah", "nahi", "nahin", "na", "cancel", "stop", "don't", "dont", "mat", "never"]);
const NO_PHRASES = [
  "not now",
  "no thanks",
  "leave it",
  "forget it",
  "rehne do",
  "mat karo",
  "cancel it",
  "don't place",
  "dont place",
  "do not place",
  "nahi chahiye",
  "nahin chahiye",
  "mat rakho",
];

/**
 * A clean, unqualified yes: "yes", "ok go ahead", "haan kar do", "yes please
 * place the order". Deliberately strict. "Yes but make it two" is NOT a yes to
 * the order that was previewed, and treating it as one would place the wrong
 * order. When in doubt this returns false and the model is not given
 * place_order; the worst case is that Genie asks again.
 */
export function isAffirmative(text: string): boolean {
  const w = words(text);
  if (w.length === 0 || w.length > 9) return false;
  if (w.some((x) => NOT_YES.has(x))) return false;
  const joined = w.join(" ");
  const hasYes = w.some((x) => YES.has(x)) || YES_PHRASES.some((p) => joined.includes(p));
  if (!hasYes) return false;
  return w.every((x) => YES.has(x) || FILLER.has(x));
}

/** Words that name the order itself. "Yes" can answer any question; "place it" can only mean one thing. */
const NAMES_THE_ORDER = /\b(?:place|order|confirm|confirmed|book|checkout|check out|buy|pay|proceed)\b/;

/**
 * A yes that says what it is a yes to: "place it", "confirm the order",
 * "order kar do". Unlike a bare "yes" or "ok", it cannot be an answer to some
 * other question Genie happened to ask last.
 */
export function isExplicitOrderConfirmation(text: string): boolean {
  return isAffirmative(text) && NAMES_THE_ORDER.test(words(text).join(" "));
}

const NO_FILLER = new Set([
  ...FILLER,
  "not",
  "leave",
  "forget",
  "rehne",
  "thanks",
  "now",
  "want",
  "need",
  "chahiye",
  "abhi",
  "ji",
  "rakho",
]);

/** A clean no to a waiting preview: "no", "nahi", "cancel it", "no thanks". Not "no peanuts". */
export function isNegative(text: string): boolean {
  const w = words(text);
  if (w.length === 0 || w.length > 6) return false;
  const joined = w.join(" ");
  const hasNo = w.some((x) => NO.has(x)) || NO_PHRASES.some((p) => joined.includes(p));
  return hasNo && w.every((x) => NO.has(x) || NO_FILLER.has(x));
}

/* -------------------------------------------------------------------------- */
/* Reading requests                                                            */
/* -------------------------------------------------------------------------- */

/** The message points at something ("it", "that one", "the usual") instead of naming it. */
const REFERENCE =
  /^(?:please |pls |can you |could you |ok |okay |and |also |then |just )*(?:make (?:it|that|them|this)\b|make\s+\d|same\b|again\b|repeat\b|once more\b|one more\b|another\b|add (?:one|1|another|two|2) more\b|double (?:it|that)\b|that one\b|this one\b|the (?:first|second|third|last|other|cheaper|cheapest|spicier|milder) one\b|(?:remove|delete|drop|change|swap|replace|cancel) (?:it|that|this|them)\b|(?:the|my) usual\b|usual\b|wahi\b|wohi\b|phir se\b|ek aur\b)/;
/** References that could mean a past order even when the cart is empty. */
const NEEDS_HISTORY = /\b(?:same|again|repeat|usual|once more|wahi|wohi|phir se)\b/;

export function isBareReference(text: string): boolean {
  return REFERENCE.test(words(text).join(" "));
}

/** The user wants to eat but has not said what: "I'm hungry", "order food", "something nice". */
const WANTS_FOOD =
  /\b(?:order|get|want|need|have|eat|eating|hungry|starving|food|khana|khaana|bhook|bhookh|something|anything|kuch|lunch|dinner|breakfast|brunch|snack|snacks|meal|craving|feed)\b/;
/** Asking Genie to choose is a request Genie can act on (it knows the profile). */
const ASKS_FOR_A_PICK =
  /\b(?:recommend|recommendation|suggest|suggestion|surprise me|you pick|you choose|your pick|your choice|what'?s good|whats good|what is good|what can i (?:eat|have|order|get)|what do you have|what are my options|options|show me|menu|popular|best|top rated|trending|kya achha|kya accha|kya hai|kya milega)\b/;
/** Not about choosing food at all. */
const OTHER_BUSINESS =
  /\b(?:track|status|where(?:'s| is)?|kahan|kab|cancel|refund|cart|basket|total|bill|preview|checkout|check out|pay|payment|profile|address|budget|allerg|diet|help|hi|hello|hey|namaste|thanks|thank you|who are you|what can you|group|friends?|together|share|link|invite|sab ke saath|doston)\b/;

/** Asking for a past order again, in English and Hinglish. */
const ASKS_FOR_USUAL =
  /\b(?:(?:the|my) usual|usual|same as (?:last time|before|always|yesterday)|same again|same order|order (?:it |that )?again|re-?order|repeat (?:my |the )?(?:last |previous )?order|(?:my |the )?last order again|what i (?:always|usually) (?:get|order|have)|wahi|wohi|phir se|dobara|pehle jaisa|roz wala)\b/;

export function isAskingForUsual(text: string): boolean {
  return ASKS_FOR_USUAL.test(words(text).join(" "));
}

/** The user hands the decision over: "you choose", "surprise me", "aap hi bata do". */
const HANDS_OVER =
  /\b(?:you (?:choose|pick|decide|select)|(?:choose|pick|decide) for me|your (?:pick|choice|call)|surprise me|up to you|you tell me|anything (?:works|is fine|will do|goes)|whatever (?:you|is best|works|is good)|dealer'?s choice|aap (?:hi )?(?:bata|chun|dekh)|tum (?:hi )?(?:bata|chun|dekh)|kuch bhi)\b/;

export function isHandingOver(text: string): boolean {
  return HANDS_OVER.test(words(text).join(" "));
}

/** Asking Genie for ideas: "what's good?", "suggest something", "kya achha hai?". Narrower than ASKS_FOR_A_PICK on purpose. */
const ASKS_FOR_SUGGESTION =
  /\b(?:recommend\w*|suggest\w*|what'?s good|whats good|what is good|what(?:'s| is) (?:nice|popular|best)|what (?:should|can|shall) i (?:eat|have|order|get|try)|what do you (?:recommend|suggest)|any (?:ideas|suggestions)|kya (?:achha|accha|acha|badhiya) (?:hai|milega)|kya (?:khau|khaun|khaye|khayein|mangwau|mangau)|kuch (?:suggest|batao|bata do)|batao kya)\b/;

export function isAskingForSuggestion(text: string): boolean {
  const t = words(text).join(" ");
  return (
    ASKS_FOR_SUGGESTION.test(t) && !/\b(?:track|status|cancel|refund|cart|bill|profile|address|order id)\b/.test(t)
  );
}

export function isVagueFoodRequest(text: string, hasSpecifics: boolean): boolean {
  if (hasSpecifics) return false;
  const t = words(text).join(" ");
  if (t === "") return false;
  if (ASKS_FOR_A_PICK.test(t)) return false;
  if (OTHER_BUSINESS.test(t) && !/\b(?:food|eat|hungry|khana|lunch|dinner|breakfast|snack|meal)\b/.test(t))
    return false;
  return WANTS_FOOD.test(t);
}

/* -------------------------------------------------------------------------- */
/* The decision                                                                */
/* -------------------------------------------------------------------------- */

const rupees = (n: number) => `Rs ${n.toLocaleString("en-IN")}`;

export function planTurn(s: TurnSignals): TurnPlan {
  const preview = s.pendingPreview;

  /* 1. A preview is waiting and the user gave a clean yes: the only way place_order is ever unlocked.
        A bare "yes" counts only when the preview is the last thing Genie showed; otherwise it could be the
        answer to a different question ("want me to swap the paneer?"), and placing the old order would be wrong.
        A yes that names the order ("place it", "confirm the order") counts either way. */
  if (preview && isAffirmative(s.text)) {
    if (!s.previewJustPresented && !isExplicitOrderConfirmation(s.text)) {
      return {
        mode: "act",
        code: "YES_TO_SOMETHING_ELSE",
        reason:
          "The user said yes, but the order preview is not what Genie last showed them, so the yes is treated as an answer to the latest question, not as permission to place the order.",
        allowPlaceOrder: false,
        directive:
          "The user said yes. An order preview exists, but it is NOT the last thing you showed them, so this yes does not confirm the order. " +
          "Work out what the yes answers from your previous message and do that. If they do mean the order, call preview_order again, " +
          "present it and ask them to confirm; their next yes will place it.",
      };
    }
    const second = preview.reconfirmationCode !== null;
    return {
      mode: "confirm",
      code: second ? "CONFIRMED_AGAIN" : "CONFIRMED",
      reason: second
        ? `The user confirmed a second time for the ${rupees(preview.total)} order, so place_order is unlocked with the reconfirmation code.`
        : "The user said yes to the order preview they were shown, so place_order is unlocked for that preview.",
      allowPlaceOrder: true,
      directive:
        "The user has just confirmed the order that was previewed. Call place_order now (its arguments are filled in for you). " +
        "Then tell them, in one or two lines, that it is placed and when it should arrive. " +
        "If place_order answers RECONFIRMATION_REQUIRED, nothing was placed: tell the user the total and why a second confirmation is needed, and ask them to confirm once more. Do not call place_order again in this turn.",
    };
  }

  /* 2. A preview is waiting and the user gave a clean no. */
  if (preview && isNegative(s.text)) {
    return {
      mode: "act",
      code: "DECLINED",
      reason: "The user declined the previewed order, so nothing is placed.",
      allowPlaceOrder: false,
      directive:
        "The user said no to the previewed order. Do not place it. Acknowledge briefly and ask what they would like to change, or whether to clear the cart.",
    };
  }

  /* 3. "The usual." Memory is a fact about the orders table, so code, not the model, decides that there is
        a usual and that this message asks for it. It also covers a yes to "your usual, or something else?".
        Refilling the cart is all this unlocks: the bill and the yes are still to come. */
  const repeatable = s.repeatable ?? null;
  if (repeatable && !preview && (isAskingForUsual(s.text) || (s.previousTurnOfferedUsual && isAffirmative(s.text)))) {
    const name = repeatable.kind === "usual" ? "their usual" : "their last order";
    return {
      mode: "act",
      code: "USUAL",
      reason: `The user asked for ${name}, and their order history has one that can be ordered today: ${repeatable.label}.`,
      allowPlaceOrder: false,
      directive:
        `The user wants ${name}. Call reorder now (pass \`restaurant\` only if they named one), then preview_order, then present the bill and ask whether to place it. ` +
        `Do not search and do not ask what they want. Call it "${repeatable.kind === "usual" ? "your usual" : "your last order"}" ` +
        "unless the reorder result says otherwise. If reorder left dishes out, say which and why before asking.",
    };
  }

  /* 4. "Make it two" with nothing that "it" could be. */
  if (isBareReference(s.text) && !s.hasSpecifics) {
    const pastOrderCounts = NEEDS_HISTORY.test(words(s.text).join(" ")) && s.hasPastOrders;
    const hasReferent = !s.cartEmpty || preview !== null || s.previousTurnShowedSomething || pastOrderCounts;
    if (!hasReferent) {
      return {
        mode: "clarify",
        code: "NOTHING_TO_REFER_TO",
        reason:
          'The message refers to something ("it", "that", "the usual") but the cart is empty and there is no earlier order or suggestion it could mean.',
        allowPlaceOrder: false,
        directive:
          "The user's message refers to something that does not exist yet: their cart is empty and nothing has been suggested or ordered. " +
          "Do not guess. Ask ONE short, friendly question to find out what they would like to order. " +
          "If you mention examples, take them only from the cuisines listed in <state>.",
      };
    }
  }

  /* 5. "You choose." The decision is Genie's now, so answering with another question, or the same list
        again, is the one thing it must not do. Found by the evals: offered three alternatives and told
        "you choose", the model apologised and offered the same three again. */
  if (isHandingOver(s.text)) {
    return {
      mode: "act",
      code: "YOUR_CHOICE",
      reason:
        "The user left the choice to Genie, so Genie picks, builds the cart and shows the bill instead of asking again.",
      allowPlaceOrder: false,
      directive:
        "The user has handed the choice to you. Do NOT ask which one they want and do NOT list options again. " +
        "Choose ONE option now: if you offered alternatives or suggestions earlier, take the best of those; if they asked for something earlier, search for that with their profile; " +
        "if there is nothing at all to go on, call get_suggestions and take the first dish of its first idea, saying why it suits right now. " +
        "It must still respect everything they asked for that can be respected (budget, diet, allergens, delivery time). " +
        "Use only dish ids that a tool result gave you; if you no longer have the id, search again. " +
        "Then add_to_cart, preview_order and present the bill. If your pick is not exactly what they first asked for, say so in one clause " +
        '("no desserts in Mumbai, so I chose ..."). Their yes is still required before anything is placed.',
    };
  }

  /* 6. "What's good?" Asking for a recommendation is not vague, it is a request Genie can answer: the
        time of day and the weather are facts, and get_suggestions turns them into dishes. */
  if (!s.hasSpecifics && isAskingForSuggestion(s.text)) {
    return {
      mode: "act",
      code: "SUGGEST",
      reason:
        "The user asked for a recommendation without naming anything, so Genie suggests from the time of day and the weather.",
      allowPlaceOrder: false,
      directive:
        "The user wants a recommendation and gave nothing else to go on. Call get_suggestions and offer two or three of its ideas: " +
        "for each, one dish with its restaurant, price and delivery time, and the reason it suits right now (the time of day, the weather). " +
        "Do not add anything to the cart yet, and do not ask what they are in the mood for: suggest, then let them choose.",
    };
  }

  /* 7. Wants food, but gave nothing to search for. Ask once; never twice. */
  if (isVagueFoodRequest(s.text, s.hasSpecifics)) {
    // Mid-conversation, a message with no specifics of its own ("order what I asked for", "get me that then")
    // is a reply to what Genie just showed, not a fresh request with nothing to go on. Asking "what would you
    // like?" at that point would be starting over.
    if (s.previousTurnShowedSomething) {
      return {
        mode: "act",
        code: "FOLLOW_UP",
        reason:
          "The message names nothing new, but it follows something Genie just showed or did, so it is read as a reply to that.",
        allowPlaceOrder: false,
        directive:
          "The user's message names nothing new. Read it as a reply to what you showed or did in your previous message and carry on from there. " +
          "Do not start over with a question about what they want. Every safety rule still applies: if what they are asking for was refused, it stays refused.",
      };
    }
    if (s.previousTurnWasQuestion) {
      return {
        mode: "act",
        code: "QUESTION_ALREADY_ASKED",
        reason:
          "The request is still vague, but a clarifying question was already asked. One question is the limit, so Genie now makes a sensible choice.",
        allowPlaceOrder: false,
        directive:
          "You already asked a clarifying question and may not ask another. Make a sensible choice for this user from their profile " +
          "(diet, allergens, budget, time of day): search, pick a well-rated option, add it and show the preview, saying briefly why you chose it and that they can change it.",
      };
    }
    // Someone with a history gets a better question than "what would you like?": their own usual, by name.
    if (repeatable) {
      const what = repeatable.kind === "usual" ? "Your usual" : "Same as last time";
      return {
        mode: "clarify",
        code: "OFFER_USUAL",
        reason: `The request names nothing to search for, but this user has ${repeatable.kind === "usual" ? "a usual" : "a past order"}, so Genie offers it instead of asking an open question.`,
        allowPlaceOrder: false,
        directive:
          `The user wants food but has not said what. Their order history has: ${repeatable.label}. ` +
          `Ask ONE short question that offers exactly that by name, in the form "${what}, <dishes> from <restaurant>, or something else today?". ` +
          "Do not list other options and do not add anything to the cart. Nothing else.",
      };
    }
    return {
      mode: "clarify",
      code: "NO_SPECIFICS",
      reason:
        "The request names no dish, cuisine or restaurant and states no constraint, so there is nothing to search for yet.",
      allowPlaceOrder: false,
      directive:
        "The user wants food but has not said what. Do not guess and do not list options. Ask ONE short question that helps most " +
        "(for example: what are they in the mood for, a cuisine or dish, or a budget). You may mention one or two examples, " +
        "taken only from the cuisines listed in <state> as available in their city. Nothing else.",
    };
  }

  /* 8. Everything else: go and do it. */
  return {
    mode: "act",
    code: "ACTIONABLE",
    reason: s.hasSpecifics
      ? "The request names something to look for or states a constraint, so Genie acts on it."
      : "Not a vague food request and nothing is awaiting confirmation, so Genie handles it directly.",
    allowPlaceOrder: false,
    directive: "",
  };
}
