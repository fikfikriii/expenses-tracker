import { Api } from "grammy";
import { addDays, formatDateId, formatPeriodId, formatRupiah, periodKey, todayJakarta } from "@/lib/dates";
import { ensureTodayRate } from "@/lib/fx";
import { runRecurring } from "@/lib/recurring";
import { runDepositInterest } from "@/lib/deposit-posting";
import { formatMoney } from "@/lib/money";
import { listActiveUsers } from "@/lib/users";
import { monthlyReport, weeklyReport } from "@/lib/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Day of week in Jakarta for a YYYY-MM-DD date, 0 = Sunday. */
function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Runs once a day around 19:00 WIB (see vercel.json). It
//  - stores the day's USD rate,
//  - then, for every user: creates their recurring transactions, logs due deposit interest, sends the weekly report on
//    Sunday and the monthly report on the 1st, and reminds them to update balances on the
//    last day of the month.
// `?force=month-end|weekly|monthly` sends that message regardless of the date (for testing).
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization");
  const fromVercelCron = (req.headers.get("user-agent") ?? "").startsWith("vercel-cron");
  if (secret ? auth !== `Bearer ${secret}` : !fromVercelCron) {
    return new Response("unauthorized", { status: 401 });
  }

  await ensureTodayRate().catch((e) => console.error("FX", e));

  const today = todayJakarta();
  const force = new URL(req.url).searchParams.get("force");
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const api = new Api(token);

  let sent = 0;
  let recurringCreated = 0;
  let interestPosted = 0;
  // Everything below is per user: their own rules, reports and reminder, sent to their own chat.
  for (const user of await listActiveUsers()) {
    const messages: string[] = [];
    const startDay = user.monthStartDay;

    try {
      const created = await runRecurring(user.id, today);
      recurringCreated += created.length;
      if (created.length > 0) {
        messages.push(
          [
            "🔁 Transaksi rutin hari ini dicatat:",
            ...created.map(
              (c) => `• ${c.rule.note || (c.rule.type === "income" ? "Pemasukan" : "Pengeluaran")} ${formatRupiah(c.rule.amount)}`,
            ),
          ].join("\n"),
        );
      }
    } catch (e) {
      console.error("recurring", user.id, e);
    }

    // Before the reports, so they include today's interest.
    try {
      const posted = await runDepositInterest(user.id, today);
      interestPosted += posted.length;
      if (posted.length > 0) {
        messages.push(
          [
            "🏦 Deposito:",
            ...posted.map((p) => {
              const paid = p.amount > 0 ? `bunga ${formatMoney(p.amount, p.currency)} masuk ${escapeHtml(p.target)}` : "bunga Rp0";
              const end = p.rolledTo
                ? `, diperpanjang sampai ${formatDateId(p.rolledTo)}`
                : p.isMaturity
                  ? ", udah jatuh tempo (kalau dicairin, catat transfernya)"
                  : "";
              return `• ${escapeHtml(p.deposit)} (${formatDateId(p.occurredOn)}): ${paid}${end}`;
            }),
          ].join("\n"),
        );
      }
    } catch (e) {
      console.error("deposit interest", user.id, e);
    }

    try {
      if (weekday(today) === 0 || force === "weekly") messages.push(await weeklyReport(user.id, today, startDay));
      // A new budget period starts on the user's start day (the 1st by default); report the one that just ended.
      if (Number(today.slice(8, 10)) === startDay || force === "monthly") {
        messages.push(await monthlyReport(user.id, periodKey(addDays(today, -1), startDay), startDay));
      }
    } catch (e) {
      console.error("report", user.id, e);
    }

    if (Number(addDays(today, 1).slice(8, 10)) === startDay || force === "month-end") {
      messages.push(
        [
          `👀 Akhir ${formatPeriodId(periodKey(today, startDay), startDay)}, waktunya update saldo!`,
          "",
          "Cek saldo tiap akun (termasuk investasi), terus kirim kayak gini:",
          "<code>saldo bca 5,2jt mandiri 3,1jt seabank 800rb</code>",
          "",
          "Nanti gua hitungin selisih yang belum kecatat bulan ini.",
        ].join("\n"),
      );
    }

    for (const text of messages) {
      await api.sendMessage(user.telegramId!, text, { parse_mode: "HTML" }).then(() => sent++, (e) => console.error(e));
    }
  }
  return Response.json({ sent, recurringCreated, interestPosted, date: formatDateId(today) });
}
