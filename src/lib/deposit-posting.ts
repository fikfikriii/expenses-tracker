import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { addDays } from "./dates";
import { netInterest, nextPayout, rollOver, type DepositTerms } from "./deposit";
import { listAllAccounts, listAllCategories, loadBalanceBook } from "./ledger";
import type { Currency } from "./money";

const { accounts, transactions } = schema;

export type PostedInterest = {
  deposit: string;
  target: string;
  amount: number;
  currency: Currency;
  occurredOn: string;
  isMaturity: boolean;
  /** Set when ARO started a new term: its maturity date. */
  rolledTo: string | null;
};

/** Logs every deposit interest payment of one user that is due by `today`. Returns what happened. */
export async function runDepositInterest(userId: number, today: string): Promise<PostedInterest[]> {
  const [all, categories] = await Promise.all([listAllAccounts(userId), listAllCategories(userId)]);
  const income = categories.filter((c) => !c.archived && c.kind === "income");
  const category = income.find((c) => /bunga/i.test(c.name)) ?? income.find((c) => /lain/i.test(c.name)) ?? income[0];
  const posted: PostedInterest[] = [];
  if (!category) return posted;

  for (const acc of all) {
    if (acc.type !== "deposit" || acc.archived) continue;
    const { startOn, tenorMonths, maturityOn, interestPaidThrough } = acc;
    if (!startOn || !tenorMonths || !maturityOn || !interestPaidThrough) continue;
    // Without a rate or a fixed amount there is nothing to calculate.
    if (acc.interestRate === null && acc.interestAmount === null) continue;

    let terms: DepositTerms = { startOn, tenorMonths, maturityOn, interestSchedule: acc.interestSchedule };
    let paidThrough: string = interestPaidThrough;
    const target = all.find((a) => a.id === acc.payoutAccountId && !a.archived) ?? acc;

    for (;;) {
      const due = nextPayout(terms, paidThrough);
      if (!due || due.date > today) break;
      // Reloaded each time: interest kept in the deposit raises the next payment.
      const principal = (await loadBalanceBook(userId)).balanceAt(acc.id, addDays(due.date, -1));
      const amount = acc.interestAmount ?? netInterest(principal, acc.interestRate!, due.months, acc.interestTax);
      const next = due.isMaturity && acc.aro ? rollOver(terms) : terms;

      // Claim the payment first so two overlapping runs can't both log it.
      const claimed = await db()
        .update(accounts)
        .set({ interestPaidThrough: due.date, startOn: next.startOn, maturityOn: next.maturityOn })
        .where(and(eq(accounts.id, acc.id), eq(accounts.userId, userId), sql`${accounts.interestPaidThrough} = ${paidThrough}`))
        .returning({ id: accounts.id });
      if (claimed.length === 0) break;

      if (amount > 0) {
        try {
          await db().insert(transactions).values({
            userId,
            type: "income",
            amount,
            occurredOn: due.date,
            accountId: target.id,
            categoryId: category.id,
            note: `Bunga deposito ${acc.name}`,
            rawText: `bunga: ${acc.name}`,
            source: "interest",
          });
        } catch (e) {
          // Release the claim so the next run retries.
          await db()
            .update(accounts)
            .set({ interestPaidThrough: paidThrough, startOn: terms.startOn, maturityOn: terms.maturityOn })
            .where(eq(accounts.id, acc.id));
          throw e;
        }
      }
      posted.push({
        deposit: acc.name,
        target: target.name,
        amount,
        currency: target.currency,
        occurredOn: due.date,
        isMaturity: due.isMaturity,
        rolledTo: next === terms ? null : next.maturityOn,
      });
      terms = next;
      paidThrough = due.date;
    }
  }
  return posted;
}
