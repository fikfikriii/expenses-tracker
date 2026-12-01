import { describe, expect, it } from "vitest";
import { addMonths, currentTerm, netInterest, nextPayout, paidThroughAfterSave, rollOver, type DepositTerms } from "./deposit";

const monthly: DepositTerms = { startOn: "2026-01-31", tenorMonths: 3, maturityOn: "2026-04-30", interestSchedule: "monthly" };

describe("addMonths", () => {
  it("keeps the day, or uses the month's last day", () => {
    expect(addMonths("2026-01-15", 3)).toBe("2026-04-15");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-30", 2)).toBe("2027-01-30");
  });
});

describe("netInterest", () => {
  it("takes tax off a months/12 share of the yearly rate", () => {
    expect(netInterest(100_000_000, 6, 1, 20)).toBe(400_000);
    expect(netInterest(100_000_000, 6, 3, 0)).toBe(1_500_000);
    expect(netInterest(0, 6, 1, 20)).toBe(0);
  });
});

describe("nextPayout", () => {
  it("pays monthly, ending on the maturity date", () => {
    expect(nextPayout(monthly, "2026-01-31")).toEqual({ date: "2026-02-28", months: 1, isMaturity: false });
    expect(nextPayout(monthly, "2026-02-28")).toEqual({ date: "2026-03-31", months: 1, isMaturity: false });
    expect(nextPayout(monthly, "2026-03-31")).toEqual({ date: "2026-04-30", months: 1, isMaturity: true });
    expect(nextPayout(monthly, "2026-04-30")).toBeNull();
  });

  it("does not pay twice when the maturity date was moved a few days", () => {
    const moved = { ...monthly, maturityOn: "2026-05-04" };
    expect(nextPayout(moved, "2026-03-31")).toEqual({ date: "2026-05-04", months: 1, isMaturity: true });
  });

  it("pays the whole tenor once at maturity", () => {
    const t = { ...monthly, interestSchedule: "maturity" as const };
    expect(nextPayout(t, "2026-02-01")).toEqual({ date: "2026-04-30", months: 3, isMaturity: true });
    expect(nextPayout(t, "2026-04-30")).toBeNull();
  });
});

describe("ARO", () => {
  it("starts the next term at maturity", () => {
    expect(rollOver(monthly)).toMatchObject({ startOn: "2026-04-30", maturityOn: "2026-07-30" });
  });

  it("moves an old start date to the running term, keeping one that matures today", () => {
    expect(currentTerm(monthly, "2026-12-01")).toMatchObject({ startOn: "2026-10-30", maturityOn: "2027-01-30" });
    expect(currentTerm(monthly, "2026-04-30")).toEqual(monthly);
  });
});

describe("paidThroughAfterSave", () => {
  it("starts from yesterday so past payments are not created", () => {
    expect(paidThroughAfterSave(null, true, "2026-12-01")).toBe("2026-11-30");
    expect(paidThroughAfterSave("2026-09-01", true, "2026-12-01")).toBe("2026-11-30");
  });

  it("keeps the value when nothing changed or today is already paid", () => {
    expect(paidThroughAfterSave("2026-11-28", false, "2026-12-01")).toBe("2026-11-28");
    expect(paidThroughAfterSave("2026-12-01", true, "2026-12-01")).toBe("2026-12-01");
  });
});
