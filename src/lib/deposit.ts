// Time deposit schedule and interest. Pure functions; the cron posting lives in deposit-posting.ts.
import { addDays, toIsoDate } from "./dates";

export type InterestSchedule = "monthly" | "maturity";

export const DEFAULT_INTEREST_TAX = 20;
export const MAX_TENOR_MONTHS = 120;

export type DepositTerms = {
  startOn: string;
  tenorMonths: number;
  /** startOn + tenor unless the user typed another day (e.g. the bank moved it off a holiday). */
  maturityOn: string;
  interestSchedule: InterestSchedule;
};

/** Same day `months` later, or that month's last day when it is shorter: 31 Jan + 1 -> 28 Feb. */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth() + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return toIsoDate(year, month, Math.min(d, last))!;
}

/** Interest after tax for `months` months, in the same unit as `principal`. A simple months/12 estimate. */
export function netInterest(principal: number, yearlyRate: number, months: number, taxRate: number): number {
  if (principal <= 0) return 0;
  return Math.round((principal * yearlyRate * months * (100 - taxRate)) / (100 * 12 * 100));
}

/** The first interest payment after `after`, or null when this term has none left. */
export function nextPayout(t: DepositTerms, after: string): { date: string; months: number; isMaturity: boolean } | null {
  if (t.interestSchedule === "maturity") {
    return t.maturityOn > after ? { date: t.maturityOn, months: t.tenorMonths, isMaturity: true } : null;
  }
  // One payment per month of the tenor; the last one falls on the maturity date.
  for (let k = 1; k <= t.tenorMonths; k++) {
    const isMaturity = k === t.tenorMonths;
    const date = isMaturity ? t.maturityOn : addMonths(t.startOn, k);
    if (!isMaturity && date >= t.maturityOn) continue;
    if (date > after) return { date, months: 1, isMaturity };
  }
  return null;
}

/** The term that follows when a deposit is rolled over automatically (ARO). */
export function rollOver<T extends DepositTerms>(t: T): T {
  return { ...t, startOn: t.maturityOn, maturityOn: addMonths(t.maturityOn, t.tenorMonths) };
}

/** For an ARO deposit entered after some terms already ended: moves to the term running on `today`. */
export function currentTerm<T extends DepositTerms>(t: T, today: string): T {
  let term = t;
  while (term.maturityOn < today && term.maturityOn > term.startOn) term = rollOver(term);
  return term;
}

/**
 * The "paid through" date after the schedule is saved. Payments before today are never created
 * after the fact (they are already part of the balance), and a changed schedule never goes back
 * before what was already paid. An unchanged schedule keeps its value so a missed day is caught up.
 */
export function paidThroughAfterSave(previous: string | null, changed: boolean, today: string): string {
  const yesterday = addDays(today, -1);
  if (!previous) return yesterday;
  return changed && previous < yesterday ? yesterday : previous;
}
