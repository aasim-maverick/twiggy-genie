import { describe, expect, it } from "vitest";
import { changesBetween, initials, shareUrl } from "@/web/lib/group";
import type { GroupView } from "@/web/lib/types";

type Member = GroupView["members"][number];
const item = (dish_id: string, name: string, quantity: number) =>
  ({
    dish_id,
    name,
    quantity,
    unit_price: 100,
    line_total: 100 * quantity,
    veg_type: "veg",
    safe_for_them: true,
  }) as Member["items"][number];
const member = (id: string, name: string, items: Member["items"] = [], over: Partial<Member> = {}): Member => ({
  id,
  name,
  is_host: false,
  is_you: false,
  item_count: items.reduce((n, i) => n + i.quantity, 0),
  subtotal: items.reduce((n, i) => n + i.line_total, 0),
  items,
  ...over,
});
const group = (members: Member[], over: Partial<GroupView> = {}): GroupView =>
  ({
    status: "open",
    is_host: false,
    host: { id: "h", name: "Asha" },
    members,
    order: null,
    share_path: "/g/ABCDEFGHJK",
    ...over,
  }) as GroupView;

const me = member("me", "Me", [], { is_you: true });
const asha = member("h", "Asha", [], { is_host: true });

describe("what changed in a group order", () => {
  it("reports who joined and what they added", () => {
    const before = group([asha, me]);
    const after = group([asha, me, member("r", "Rahul", [item("D0001", "Mysore Masala Dosa", 2)])]);
    expect(changesBetween(before, after)).toEqual(["Rahul joined", "Rahul added 2 × Mysore Masala Dosa"]);
  });

  it("reports more, fewer and removed", () => {
    const before = group([member("h", "Asha", [item("D0001", "Dosa", 1), item("D0005", "Idli Sambar", 2)]), me]);
    const after = group([member("h", "Asha", [item("D0001", "Dosa", 3), item("D0005", "Idli Sambar", 1)]), me]);
    expect(changesBetween(before, after)).toEqual(["Asha now has 3 × Dosa", "Asha cut Idli Sambar to 1"]);
    const gone = group([member("h", "Asha", [item("D0001", "Dosa", 3)]), me]);
    expect(changesBetween(after, gone)).toEqual(["Asha removed Idli Sambar"]);
  });

  it("says nothing about the viewer's own changes, or when nothing changed", () => {
    const before = group([asha, me]);
    const mine = group([asha, member("me", "Me", [item("D0001", "Dosa", 1)], { is_you: true })]);
    expect(changesBetween(before, mine)).toEqual([]);
    expect(changesBetween(before, before)).toEqual([]);
  });

  it("tells members when the host places or closes, and follows the order", () => {
    const open = group([asha, me]);
    const placed = group([asha, me], { status: "placed", order: { status: "PLACED" } as GroupView["order"] });
    expect(changesBetween(open, placed)).toEqual(["Asha placed the order"]);
    const cooking = group([asha, me], { status: "placed", order: { status: "PREPARING" } as GroupView["order"] });
    expect(changesBetween(placed, cooking)).toEqual(["The kitchen has started cooking"]);
    expect(changesBetween(open, group([asha, me], { status: "closed" }))).toEqual(["Asha closed the group order"]);
    // The host does not need telling what they did themselves.
    expect(
      changesBetween(group([asha, me], { is_host: true }), group([asha, me], { is_host: true, status: "closed" })),
    ).toEqual([]);
  });
});

describe("small things", () => {
  it("builds the link to share from the page's address", () => {
    expect(shareUrl("https://twiggy.example/", group([]))).toBe("https://twiggy.example/g/ABCDEFGHJK");
  });

  it("makes initials for an avatar", () => {
    expect(initials("Asha Rao")).toBe("AR");
    expect(initials("meera")).toBe("ME");
    expect(initials("Kabir Singh Bedi")).toBe("KB");
    expect(initials("  ")).toBe("?");
  });
});
