/**
 * Dataset ids look like R007 and D0042. People and models type "r7", "R7",
 * "7" or " d42 ". These helpers accept all of those and return the canonical
 * form, or null when the text is not an id at all.
 */
export function normalizeRestaurantId(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const m = /^r?0*(\d{1,6})$/i.exec(String(input).trim());
  return m ? `R${m[1]!.padStart(3, "0")}` : null;
}

export function normalizeDishId(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const m = /^d?0*(\d{1,7})$/i.exec(String(input).trim());
  return m ? `D${m[1]!.padStart(4, "0")}` : null;
}
