import { describe, expect, it } from "vitest";
import { ago, clock, greeting, newChatId, plural, rupees } from "@/web/lib/format";
import { parseInline, parseMarkdown } from "@/web/lib/markdown";

describe("reading Genie's Markdown", () => {
  it("reads bold, italic and code, and leaves the rest as text", () => {
    expect(parseInline("Try **Masala Dosa** at *Chaat Hub 1* for `₹343` now")).toEqual([
      { kind: "text", value: "Try " },
      { kind: "bold", value: "Masala Dosa" },
      { kind: "text", value: " at " },
      { kind: "italic", value: "Chaat Hub 1" },
      { kind: "text", value: " for " },
      { kind: "code", value: "₹343" },
      { kind: "text", value: " now" },
    ]);
  });

  it("does not mistake snake_case or a lone star for emphasis", () => {
    expect(parseInline("tree_nut and max_price")).toEqual([{ kind: "text", value: "tree_nut and max_price" }]);
    expect(parseInline("4 * 2 = 8")).toEqual([{ kind: "text", value: "4 * 2 = 8" }]);
  });

  it("shows unfinished emphasis as plain text while a reply is still streaming", () => {
    expect(parseInline("I found **Masala Do")).toEqual([{ kind: "text", value: "I found **Masala Do" }]);
  });

  it("groups paragraphs, bullet lists, numbered lists and headings", () => {
    const blocks = parseMarkdown(
      [
        "Here are some options:",
        "",
        "1. **Dosa** from A",
        "2. Idli from B",
        "",
        "- one",
        "* two",
        "",
        "## Total",
        "It comes to ₹343.",
        "Shall I place it?",
      ].join("\n"),
    );
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "list", "list", "heading", "paragraph"]);
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: true });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: false });
    expect((blocks[1] as { items: unknown[] }).items).toHaveLength(2);
    // Lines of one paragraph stay together, with the line break kept.
    expect(blocks[4]).toEqual({
      kind: "paragraph",
      inlines: [{ kind: "text", value: "It comes to ₹343.\nShall I place it?" }],
    });
  });

  it("never yields HTML: markup in a reply stays text", () => {
    const [block] = parseMarkdown('<img src=x onerror="alert(1)"> hello');
    expect(block).toEqual({
      kind: "paragraph",
      inlines: [{ kind: "text", value: '<img src=x onerror="alert(1)"> hello' }],
    });
  });

  it("returns nothing for an empty reply", () => {
    expect(parseMarkdown("  \n\n ")).toEqual([]);
  });
});

describe("formatting", () => {
  it("writes rupees the Indian way", () => {
    expect(rupees(343)).toBe("₹343");
    expect(rupees(123456)).toBe("₹1,23,456");
  });

  it("counts down without going negative", () => {
    expect(clock(125)).toBe("2:05");
    expect(clock(-4)).toBe("0:00");
  });

  it("says how long ago in the nearest sensible unit", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    expect(ago("2026-12-22T11:59:50Z", now)).toBe("just now");
    expect(ago("2026-12-22T11:40:00Z", now)).toBe("20 min ago");
    expect(ago("2026-12-22T07:00:00Z", now)).toBe("5 h ago");
    expect(ago("2026-12-20T12:00:00Z", now)).toBe("2 d ago");
  });

  it("pluralises", () => {
    expect(plural(1, "item")).toBe("1 item");
    expect(plural(3, "dish", "dishes")).toBe("3 dishes");
  });

  it("greets by the hour", () => {
    expect(greeting(8)).toBe("Good morning");
    expect(greeting(13)).toBe("Lunch time");
    expect(greeting(17)).toBe("Chai time");
    expect(greeting(21)).toBe("Dinner time");
    expect(greeting(2)).toBe("Late-night cravings");
  });

  it("makes conversation ids the server accepts", () => {
    const id = newChatId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newChatId()).not.toBe(id);
  });
});
