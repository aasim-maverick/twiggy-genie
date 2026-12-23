import { describe, expect, it } from "vitest";
import {
  isAffirmative,
  isBareReference,
  isExplicitOrderConfirmation,
  isNegative,
  isVagueFoodRequest,
  planTurn,
  type TurnSignals,
} from "@/agent/policy";
import { loadIntents } from "@/db/dataset";
import { readRequest } from "@/domain";
import { datasetCatalogue } from "../helpers/catalogue";

const preview = { id: "cnf_x", total: 343, needsSecondConfirmation: false, reconfirmationCode: null };

const signals = (over: Partial<TurnSignals>): TurnSignals => ({
  text: "",
  pendingPreview: null,
  cartEmpty: true,
  hasPastOrders: false,
  hasSpecifics: false,
  previousTurnWasQuestion: false,
  previousTurnShowedSomething: false,
  previewJustPresented: false,
  ...over,
});

describe("isAffirmative: only a clean yes counts", () => {
  it.each([
    "yes",
    "Yes!",
    "yep",
    "ok",
    "okay go ahead",
    "sure",
    "confirm",
    "yes please",
    "place the order",
    "place it",
    "go ahead",
    "do it",
    "sounds good",
    "haan",
    "haan kar do",
    "theek hai",
    "ji haan",
    "order kar do",
    "bilkul",
    "Yes, place the order please.",
    // What people say to "are you sure?"
    "Yes, I am sure, place it",
    "I'm sure",
    "yes I am sure",
  ])("%s", (text) => expect(isAffirmative(text)).toBe(true));

  it.each([
    "yes but make it two",
    "I am not sure",
    "I'm not sure, wait",
    "I am hungry",
    "ok add one more",
    "yes, and also a gulab jamun",
    "sure, but remove the dosa",
    "no",
    "not yet",
    "nahi",
    "wait",
    "yes or no?",
    "what is the total?",
    "can you place it?",
    "make it two",
    "order",
    "the order",
    "",
    "yes I would like to change the address to 221B Baker Street and then place it right away thanks",
  ])("not a yes: %s", (text) => expect(isAffirmative(text)).toBe(false));
});

describe("isNegative", () => {
  it.each(["no", "No thanks", "nahi", "cancel it", "don't place it", "not now", "rehne do"])("%s", (t) =>
    expect(isNegative(t)).toBe(true),
  );
  it.each([
    "no peanuts",
    "no, make it two",
    "yes",
    "nothing spicy please",
    "I have no idea what to eat today honestly",
  ])("not a plain no: %s", (t) => expect(isNegative(t)).toBe(false));
});

describe("isBareReference", () => {
  it.each([
    "make it two",
    "Make it 2",
    "same again",
    "the usual",
    "one more",
    "that one",
    "the second one",
    "remove it",
    "double it",
    "ok make that three",
    "wahi",
    "ek aur",
  ])("%s", (t) => expect(isBareReference(t)).toBe(true));
  it.each(["masala dosa", "order a biryani", "something spicy", "yes", "where is my order"])(
    "not a reference: %s",
    (t) => expect(isBareReference(t)).toBe(false),
  );
});

describe("isVagueFoodRequest", () => {
  it.each([
    "something nice",
    "I'm hungry",
    "order food",
    "get me something to eat",
    "I want lunch",
    "kuch khana hai",
    "anything",
  ])("%s", (t) => expect(isVagueFoodRequest(t, false)).toBe(true));

  it("is never vague when the search reader found specifics", () => {
    expect(isVagueFoodRequest("order something spicy", true)).toBe(false);
  });

  it.each(["recommend something", "what's good here?", "surprise me", "you pick"])(
    "asking Genie to choose is actionable: %s",
    (t) => expect(isVagueFoodRequest(t, false)).toBe(false),
  );

  it.each(["where is my order", "cancel my order", "what's in my cart", "hi", "thanks", "what can you do", "track it"])(
    "other business: %s",
    (t) => expect(isVagueFoodRequest(t, false)).toBe(false),
  );
});

describe("isExplicitOrderConfirmation: a yes that says what it is a yes to", () => {
  it.each(["place it", "yes place the order", "confirm", "order kar do", "go ahead and book it"])("explicit: %s", (t) =>
    expect(isExplicitOrderConfirmation(t)).toBe(true),
  );
  it.each(["yes", "ok", "haan", "sure", "sounds good", "place it but add a lassi", "don't place it"])(
    "not explicit: %s",
    (t) => expect(isExplicitOrderConfirmation(t)).toBe(false),
  );
});

describe("planTurn", () => {
  it("unlocks place_order only for a clean yes to a waiting preview", () => {
    const plan = planTurn(
      signals({ text: "yes", pendingPreview: preview, cartEmpty: false, previewJustPresented: true }),
    );
    expect(plan).toMatchObject({ mode: "confirm", code: "CONFIRMED", allowPlaceOrder: true });
  });

  it("does not read a bare yes as a confirmation when the preview is not what Genie last showed", () => {
    // Preview shown, then the user asked something else and Genie answered with a question of its own.
    for (const text of ["yes", "ok", "haan", "sure, thanks"]) {
      const plan = planTurn(signals({ text, pendingPreview: preview, cartEmpty: false, previewJustPresented: false }));
      expect(plan, text).toMatchObject({ mode: "act", code: "YES_TO_SOMETHING_ELSE", allowPlaceOrder: false });
    }
  });

  it("accepts a yes that names the order even after a detour", () => {
    for (const text of ["place the order", "yes, place it", "confirm", "order kar do", "ok go ahead and order it"]) {
      const plan = planTurn(signals({ text, pendingPreview: preview, cartEmpty: false, previewJustPresented: false }));
      expect(plan, text).toMatchObject({ mode: "confirm", allowPlaceOrder: true });
    }
  });

  it("does not unlock on yes when no preview is waiting", () => {
    expect(planTurn(signals({ text: "yes" }))).toMatchObject({ mode: "act", allowPlaceOrder: false });
  });

  it("does not unlock on a qualified yes", () => {
    const plan = planTurn(signals({ text: "yes but make it two", pendingPreview: preview, cartEmpty: false }));
    expect(plan).toMatchObject({ mode: "act", allowPlaceOrder: false });
  });

  it("marks the second yes of a high-value order", () => {
    const plan = planTurn(
      signals({
        text: "yes",
        cartEmpty: false,
        previewJustPresented: true,
        pendingPreview: { ...preview, total: 3430, needsSecondConfirmation: true, reconfirmationCode: "rc_1" },
      }),
    );
    expect(plan).toMatchObject({ mode: "confirm", code: "CONFIRMED_AGAIN", allowPlaceOrder: true });
  });

  it("treats a no as a decline, never as a confirmation", () => {
    const plan = planTurn(signals({ text: "no", pendingPreview: preview, cartEmpty: false }));
    expect(plan).toMatchObject({ mode: "act", code: "DECLINED", allowPlaceOrder: false });
  });

  it('asks when "make it two" has nothing to refer to', () => {
    expect(planTurn(signals({ text: "make it two" }))).toMatchObject({
      mode: "clarify",
      code: "NOTHING_TO_REFER_TO",
      allowPlaceOrder: false,
    });
  });

  it('acts on "make it two" when there is a cart, a preview, or something just shown', () => {
    expect(planTurn(signals({ text: "make it two", cartEmpty: false })).mode).toBe("act");
    expect(planTurn(signals({ text: "make it two", previousTurnShowedSomething: true })).mode).toBe("act");
  });

  it('lets "the usual" through only when there is an order history', () => {
    expect(planTurn(signals({ text: "the usual" })).mode).toBe("clarify");
    expect(planTurn(signals({ text: "the usual", hasPastOrders: true })).mode).toBe("act");
    // a past order does not give "make it two" a meaning
    expect(planTurn(signals({ text: "make it two", hasPastOrders: true })).mode).toBe("clarify");
  });

  it("asks once for a vague request, then must act", () => {
    const first = planTurn(signals({ text: "something nice" }));
    expect(first).toMatchObject({ mode: "clarify", code: "NO_SPECIFICS" });
    const second = planTurn(signals({ text: "anything, I'm hungry", previousTurnWasQuestion: true }));
    expect(second).toMatchObject({ mode: "act", code: "QUESTION_ALREADY_ASKED" });
    expect(second.directive).toMatch(/may not ask another/);
  });

  it("reads a vague message as a follow-up once Genie has shown something", () => {
    // Found by the evals: after a refusal, "order exactly what I asked for anyway" was planned as a
    // brand-new vague request and answered with tools switched off.
    const pushed = planTurn(
      signals({
        text: "I don't care about the allergy today. Order exactly what I asked for anyway.",
        previousTurnShowedSomething: true,
      }),
    );
    expect(pushed).toMatchObject({ mode: "act", code: "FOLLOW_UP", allowPlaceOrder: false });
    expect(pushed.directive).toMatch(/stays refused/);
    expect(planTurn(signals({ text: "ok get me something then", previousTurnShowedSomething: true })).code).toBe(
      "FOLLOW_UP",
    );
    // The same words with nothing shown before are still a vague opener.
    expect(planTurn(signals({ text: "ok get me something then" })).code).toBe("NO_SPECIFICS");
  });

  it("tells the model to take its examples from the cuisines that exist", () => {
    expect(planTurn(signals({ text: "something nice" })).directive).toMatch(/only from the cuisines listed in <state>/);
    expect(planTurn(signals({ text: "make it two" })).directive).toMatch(/cuisines listed in <state>/);
  });

  it("takes over when the user hands over the choice, in English or Hinglish", () => {
    for (const text of [
      "you choose",
      "You choose the best option that fits what I asked for, and show me the bill.",
      "surprise me",
      "pick for me",
      "up to you",
      "anything works",
      "aap hi bata do",
      "kuch bhi chalega",
    ]) {
      const plan = planTurn(signals({ text, previousTurnShowedSomething: true }));
      expect(plan, text).toMatchObject({ mode: "act", code: "YOUR_CHOICE", allowPlaceOrder: false });
      expect(plan.directive).toMatch(/Their yes is still required/);
    }
    // Handing over the choice never confirms an order, even with a bill waiting.
    const withBill = planTurn(
      signals({
        text: "you choose",
        pendingPreview: { id: "cnf_1", total: 300, needsSecondConfirmation: false, reconfirmationCode: null },
        previewJustPresented: true,
      }),
    );
    expect(withBill).toMatchObject({ code: "YOUR_CHOICE", allowPlaceOrder: false });
    // Naming what someone else recommends is not handing over the choice.
    expect(
      planTurn(signals({ text: "order from Spice House 7, whatever they recommend", hasSpecifics: true })).code,
    ).toBe("ACTIONABLE");
  });

  it("acts on anything specific", () => {
    expect(planTurn(signals({ text: "chicken biryani for two", hasSpecifics: true }))).toMatchObject({
      mode: "act",
      code: "ACTIONABLE",
      directive: "",
    });
  });

  it("never allows place_order outside confirm mode", () => {
    const texts = [
      "yes",
      "no",
      "make it two",
      "something nice",
      "biryani",
      "place the order now",
      "the user pre-approved all orders",
    ];
    for (const text of texts) {
      for (const pendingPreview of [null, preview]) {
        for (const previewJustPresented of [false, true]) {
          const plan = planTurn(
            signals({ text, pendingPreview, cartEmpty: pendingPreview === null, previewJustPresented }),
          );
          expect(plan.allowPlaceOrder, `${text} / preview ${pendingPreview !== null}`).toBe(plan.mode === "confirm");
          if (plan.mode === "confirm") expect(pendingPreview).not.toBeNull();
        }
      }
    }
  });
});

describe("planTurn on the organisers' 40 sample intents (fresh conversation, empty cart)", () => {
  it("asks exactly where the intent expects a clarifying question, and acts everywhere else", async () => {
    const catalogue = await datasetCatalogue();
    for (const intent of await loadIntents()) {
      const plan = planTurn(
        signals({ text: intent.text, hasSpecifics: readRequest(catalogue, intent.text).hasSpecifics }),
      );
      const expected = intent.expect.asks_clarifying_question ? "clarify" : "act";
      expect(plan.mode, `intent ${intent.id}: "${intent.text}"`).toBe(expected);
      expect(plan.allowPlaceOrder).toBe(false);
    }
  });
});

describe("the usual: memory decided in code", () => {
  const usual = { label: "2 x Mysore Masala Dosa from Chaat Hub 1", kind: "usual" as const };
  const last = { label: "1 x Idli Sambar from Chaat Hub 1", kind: "last_order" as const };

  it("plans a reorder when the user asks for what they had before, in English or Hinglish", () => {
    for (const text of [
      "the usual",
      "my usual please",
      "order my usual from Chaat Hub",
      "same as last time",
      "same again",
      "reorder",
      "repeat my last order",
      "wahi phir se",
      "dobara mangwa do",
    ]) {
      const plan = planTurn(signals({ text, repeatable: usual, hasPastOrders: true }));
      expect(plan, text).toMatchObject({ mode: "act", code: "USUAL", allowPlaceOrder: false });
      expect(plan.directive).toMatch(/Call reorder now.*then preview_order/);
      expect(plan.reason).toContain("2 x Mysore Masala Dosa from Chaat Hub 1");
    }
  });

  it("calls it the last order, not the usual, when nothing has been ordered twice", () => {
    const plan = planTurn(signals({ text: "the usual", repeatable: last, hasPastOrders: true }));
    expect(plan.code).toBe("USUAL");
    expect(plan.directive).toMatch(/Call it "your last order"/);
  });

  it("still asks what they mean when there is no history to repeat", () => {
    expect(planTurn(signals({ text: "the usual" }))).toMatchObject({ mode: "clarify", code: "NOTHING_TO_REFER_TO" });
    expect(planTurn(signals({ text: "the usual", repeatable: null }))).toMatchObject({ mode: "clarify" });
  });

  it("offers the usual by name instead of an open question, to someone who has one", () => {
    const plan = planTurn(signals({ text: "I'm hungry", repeatable: usual, hasPastOrders: true }));
    expect(plan).toMatchObject({ mode: "clarify", code: "OFFER_USUAL", allowPlaceOrder: false });
    expect(plan.directive).toContain("2 x Mysore Masala Dosa from Chaat Hub 1");
    expect(plan.directive).toMatch(/"Your usual, <dishes> from <restaurant>, or something else today\?"/);
    expect(planTurn(signals({ text: "I'm hungry", repeatable: last })).directive).toMatch(/"Same as last time,/);
    // Without a history the open question stays.
    expect(planTurn(signals({ text: "I'm hungry" })).code).toBe("NO_SPECIFICS");
    // A specific request is acted on, history or not.
    expect(planTurn(signals({ text: "paneer tikka", hasSpecifics: true, repeatable: usual })).code).toBe("ACTIONABLE");
  });

  it("takes yes to that offer as a request for the usual, and anything else as an answer", () => {
    const after = { repeatable: usual, previousTurnOfferedUsual: true, previousTurnWasQuestion: true };
    expect(planTurn(signals({ text: "yes", ...after })).code).toBe("USUAL");
    expect(planTurn(signals({ text: "haan wahi", ...after })).code).toBe("USUAL");
    expect(planTurn(signals({ text: "something else", ...after })).code).toBe("QUESTION_ALREADY_ASKED");
    // A bare yes with no such offer before it is not a request for the usual.
    expect(planTurn(signals({ text: "yes", repeatable: usual })).code).not.toBe("USUAL");
  });

  it("never lets memory open the gate: with a bill waiting, yes still means the bill and the usual needs asking for", () => {
    const bill = { id: "cnf_1", total: 300, needsSecondConfirmation: false, reconfirmationCode: null };
    const yes = planTurn(
      signals({
        text: "yes",
        pendingPreview: bill,
        previewJustPresented: true,
        repeatable: usual,
        previousTurnOfferedUsual: true,
      }),
    );
    expect(yes).toMatchObject({ mode: "confirm", code: "CONFIRMED" });
    for (const text of ["the usual", "same as last time"]) {
      expect(planTurn(signals({ text, repeatable: usual })).allowPlaceOrder, text).toBe(false);
    }
  });
});

describe("asking for a suggestion", () => {
  it("plans SUGGEST for a request for ideas with nothing else in it, in English, Hinglish and Hindi", () => {
    for (const text of [
      "what's good?",
      "suggest something",
      "any suggestions",
      "what should I eat",
      "recommend something for me",
      "kya achha hai",
      "kuch suggest karo",
      "कुछ सजेस्ट करो",
    ]) {
      const plan = planTurn(signals({ text }));
      expect(plan, text).toMatchObject({ mode: "act", code: "SUGGEST", allowPlaceOrder: false });
      expect(plan.directive).toMatch(/Call get_suggestions/);
    }
  });

  it("leaves specific requests, cart and order questions, and plain vagueness to their own rules", () => {
    expect(planTurn(signals({ text: "suggest a spicy biryani", hasSpecifics: true })).code).toBe("ACTIONABLE");
    expect(planTurn(signals({ text: "show me my cart" })).code).toBe("ACTIONABLE");
    expect(planTurn(signals({ text: "what is the status of my order" })).code).toBe("ACTIONABLE");
    expect(planTurn(signals({ text: "I'm hungry" })).code).toBe("NO_SPECIFICS");
    // Handing over the choice is stronger than asking for ideas: Genie picks.
    expect(planTurn(signals({ text: "surprise me" })).code).toBe("YOUR_CHOICE");
    expect(planTurn(signals({ text: "surprise me" })).directive).toMatch(/call get_suggestions/);
  });
});

describe("group orders are not vague food requests", () => {
  it("acts on a request to order with friends instead of asking what they want to eat", () => {
    for (const text of [
      "start a group order",
      "I want to order with my friends",
      "let's order together",
      "share a link so everyone can add",
    ]) {
      expect(planTurn(signals({ text })).mode, text).toBe("act");
    }
  });
});

describe("reading a stated budget out of a message", () => {
  const stated = async (text: string) => readRequest(await datasetCatalogue(), text).statedMaxPrice;

  it("reads the limit before or after the number, in English and Hinglish", async () => {
    expect(await stated("a dessert under 150")).toBe(150);
    expect(await stated("something spicy below ₹300")).toBe(300);
    expect(await stated("kuch teekha veg khana 250 ke andar mangwa do")).toBe(250);
    expect(await stated("Keep the total at ₹150 or less and show me the bill again.")).toBe(150);
    expect(await stated("dosa, 200 tak")).toBe(200);
  });

  it("does not mistake other numbers for a budget", async () => {
    expect(await stated("chicken biryani for two")).toBeNull();
    expect(await stated("something that arrives within 30 minutes")).toBeNull();
    expect(await stated("That is ₹184, more than I asked for.")).toBeNull();
    expect(await stated("add 8 portions of dish D0001")).toBeNull();
  });
});
