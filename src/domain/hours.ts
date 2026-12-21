/**
 * Opening hours such as "10:00-23:00" or "18:00-02:00" (which wraps past midnight).
 * Stored as minutes since midnight so "is it open at 01:30?" is integer maths.
 */
export interface OpeningHours {
  opensMin: number;
  closesMin: number;
}

const HOURS_PATTERN = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

export function parseOpeningHours(text: string): OpeningHours | null {
  const m = HOURS_PATTERN.exec(text.trim());
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number) as [number, number, number, number];
  if (h1 > 24 || h2 > 24 || m1 > 59 || m2 > 59) return null;
  return { opensMin: (h1 % 24) * 60 + m1, closesMin: (h2 % 24) * 60 + m2 };
}

/** `minuteOfDay` is local (IST) minutes since midnight, 0 to 1439. */
export function isWithinHours(hours: OpeningHours, minuteOfDay: number): boolean {
  const { opensMin, closesMin } = hours;
  if (opensMin === closesMin) return true; // open around the clock
  if (opensMin < closesMin) return minuteOfDay >= opensMin && minuteOfDay < closesMin;
  return minuteOfDay >= opensMin || minuteOfDay < closesMin; // wraps midnight
}

/** Minutes since midnight in India Standard Time (UTC+5:30, no daylight saving). */
export function istMinuteOfDay(now: Date): number {
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utcMinutes + 330) % 1440;
}
