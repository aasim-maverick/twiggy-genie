/** Small, pure formatting helpers shared by every screen. */

export const rupees = (n: number): string => `₹${Math.round(n).toLocaleString("en-IN")}`;

export const minutes = (n: number): string => `${n} min`;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const DIET_LABELS: Record<string, string> = {
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
};
export const dietLabel = (diet: string): string => DIET_LABELS[diet] ?? diet;

const DIET_HINTS: Record<string, string> = {
  veg: "No meat, fish or egg",
  jain: "Veg, and Jain-friendly dishes only",
  eggetarian: "Vegetarian plus egg",
  nonveg: "Everything on the menu",
};
export const dietHint = (diet: string): string => DIET_HINTS[diet] ?? "";

const ALLERGEN_LABELS: Record<string, string> = {
  dairy: "Dairy",
  gluten: "Gluten",
  soy: "Soy",
  peanut: "Peanut",
  tree_nut: "Tree nuts",
  egg: "Egg",
  shellfish: "Shellfish",
};
export const allergenLabel = (a: string): string => ALLERGEN_LABELS[a] ?? a.replace(/_/g, " ");

const STATUS_LABELS: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Cooking",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
export const statusLabel = (s: string): string => STATUS_LABELS[s] ?? s;

/** "4:05" from a number of seconds; never negative. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", then a date. */
export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 7 * 86_400) return `${Math.round(seconds / 86_400)} d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

export const timeOfDay = (iso: string): string =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });

/** A greeting that knows the hour, in the app's voice. */
export function greeting(hour = new Date().getHours()): string {
  if (hour < 5) return "Late-night cravings";
  if (hour < 11) return "Good morning";
  if (hour < 16) return "Lunch time";
  if (hour < 19) return "Chai time";
  return "Dinner time";
}

export const newChatId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `chat_${Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("")}`;
};
