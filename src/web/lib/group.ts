import type { GroupView } from "./types";

/**
 * What changed in a group order between two views of it, as short sentences:
 * "Rahul joined", "Meera added 2 × Masala Dosa". The page shows them as
 * toasts when the live stream pushes a new view, so everyone can see the cart
 * being filled without staring at it. The viewer's own changes are left out:
 * they know what they just did.
 */
export function changesBetween(before: GroupView, after: GroupView): string[] {
  const out: string[] = [];
  const earlier = new Map(before.members.map((m) => [m.id, m]));

  for (const member of after.members) {
    if (member.is_you) continue;
    const was = earlier.get(member.id);
    if (!was) {
      out.push(`${member.name} joined`);
      // Someone who joins and adds in one breath is reported for both.
    }
    const had = new Map((was?.items ?? []).map((i) => [i.dish_id, i]));
    for (const item of member.items) {
      const old = had.get(item.dish_id);
      if (!old) out.push(`${member.name} added ${item.quantity} × ${item.name}`);
      else if (item.quantity > old.quantity) out.push(`${member.name} now has ${item.quantity} × ${item.name}`);
      else if (item.quantity < old.quantity) out.push(`${member.name} cut ${item.name} to ${item.quantity}`);
      had.delete(item.dish_id);
    }
    for (const gone of had.values()) out.push(`${member.name} removed ${gone.name}`);
  }

  if (before.status !== after.status) {
    if (after.status === "placed" && !after.is_host) out.push(`${after.host.name} placed the order`);
    if (after.status === "closed" && !after.is_host) out.push(`${after.host.name} closed the group order`);
  }
  const was = before.order?.status;
  const now = after.order?.status;
  if (was && now && was !== now) out.push(ORDER_LINE[now] ?? `The order is ${now.toLowerCase().replace(/_/g, " ")}`);
  return out;
}

const ORDER_LINE: Record<string, string> = {
  ACCEPTED: "The restaurant accepted the order",
  PREPARING: "The kitchen has started cooking",
  OUT_FOR_DELIVERY: "The rider is on the way",
  DELIVERED: "Delivered. Khana garam hai!",
  CANCELLED: "The order was cancelled",
};

/** The full link to share, given the page's own address. */
export const shareUrl = (origin: string, group: Pick<GroupView, "share_path">): string =>
  `${origin.replace(/\/+$/, "")}${group.share_path}`;

/** Two letters for an avatar: "Asha Rao" is "AR", "meera" is "ME". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words.at(-1)![0]!).toUpperCase();
}
