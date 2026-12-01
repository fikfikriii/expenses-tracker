"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { isOwner } from "@/lib/users";
import { extractAmount } from "@/lib/parse";
import { schema } from "@/db";
import { convert, parseFormAmount, type Currency } from "@/lib/money";
import { createRecurring, deleteRecurring, updateRecurring } from "@/lib/recurring";
import { todayJakarta, toIsoDate } from "@/lib/dates";
import { isRisk, type Risk } from "@/lib/risk";
import {
  addMonths,
  currentTerm,
  paidThroughAfterSave,
  DEFAULT_INTEREST_TAX,
  MAX_TENOR_MONTHS,
  type InterestSchedule,
} from "@/lib/deposit";
import { parseRate } from "@/lib/maturity";
import { currentRate, deleteRate, saveRate } from "@/lib/fx";
import {
  createAccount,
  createCategory,
  createTransaction,
  deleteSnapshot,
  deleteTransaction,
  listAllAccounts,
  listAllCategories,
  loadBalanceBook,
  saveSnapshots,
  setBudget,
  updateAccount,
  updateCategory,
  updateTransaction,
  type TxInput,
} from "@/lib/ledger";

export type FormState = { error?: string; ok?: boolean } | null;

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const int = (f: FormData, k: string) => {
  const n = Number(f.get(k));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Amount for an account currency: "15rb" / "1,5jt" for IDR, "1250.50" / "$1,250.50" for USD. */
function moneyFrom(f: FormData, k: string, currency: Currency): number | null {
  return parseFormAmount(str(f, k), currency, (s) => extractAmount(s).amount);
}

/** "Latte, starbucks ,kopken" -> ["latte", "starbucks", "kopken"] */
function splitList(raw: string): string[] {
  return [...new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

/** "2026-12-31" -> itself when it is a real date, else null. */
function validIsoDate(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  return m ? toIsoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

function refresh() {
  revalidatePath("/", "layout");
}

function isUniqueViolation(e: unknown): boolean {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
}

async function readTx(userId: number, f: FormData): Promise<TxInput | string> {
  const type = str(f, "type") as TxInput["type"];
  if (!["expense", "income", "transfer"].includes(type)) return "Tipe transaksi nggak valid.";
  const occurredOn = str(f, "occurredOn");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn)) return "Tanggal nggak valid.";
  const accountId = int(f, "accountId");
  if (!accountId) return "Pilih akun.";
  const toAccountId = type === "transfer" ? int(f, "toAccountId") : null;
  if (type === "transfer" && (!toAccountId || toAccountId === accountId)) {
    return "Pilih akun tujuan yang beda.";
  }
  const categoryId = type === "transfer" ? null : int(f, "categoryId");
  if (type !== "transfer" && !categoryId) return "Pilih kategori.";

  const [accs, cats] = await Promise.all([listAllAccounts(userId), listAllCategories(userId)]);
  if (!accs.some((a) => a.id === accountId) || (toAccountId && !accs.some((a) => a.id === toAccountId))) {
    return "Akun nggak valid.";
  }
  if (categoryId && !cats.some((c) => c.id === categoryId)) return "Kategori nggak valid.";
  const cur = (id: number | null): Currency => accs.find((a) => a.id === id)?.currency ?? "IDR";
  const amount = moneyFrom(f, "amount", cur(accountId));
  if (!amount || amount <= 0) return "Nominal nggak kebaca.";

  let toAmount: number | null = null;
  if (type === "transfer" && cur(accountId) !== cur(toAccountId)) {
    toAmount = moneyFrom(f, "toAmount", cur(toAccountId));
    if (!toAmount) {
      const rate = await currentRate();
      if (!rate) return "Kurs USD belum ada. Isi nominal yang diterima, atau isi kurs di halaman Saldo.";
      toAmount = convert(amount, cur(accountId), cur(toAccountId!), rate);
    }
  }
  return { type, amount, toAmount, occurredOn, accountId, toAccountId, categoryId, note: str(f, "note") };
}

export async function saveTransaction(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const input = await readTx(user.id, f);
  if (typeof input === "string") return { error: input };
  const id = int(f, "id");
  if (id) await updateTransaction(user.id, id, input);
  else await createTransaction(user.id, input);
  refresh();
  if (id) redirect(str(f, "returnTo") || "/transactions");
  return { ok: true };
}

export async function removeTransaction(f: FormData) {
  const user = await requireUser();
  const id = int(f, "id");
  if (id) await deleteTransaction(user.id, id);
  refresh();
  redirect(str(f, "returnTo") || "/transactions");
}

const ACCOUNT_TYPES = schema.accountType.enumValues;

export async function saveAccount(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const name = str(f, "name");
  if (!name) return { error: "Nama akun wajib diisi." };
  const type = str(f, "type") as (typeof ACCOUNT_TYPES)[number];
  if (!ACCOUNT_TYPES.includes(type)) return { error: "Tipe akun nggak valid." };
  const raw = str(f, "initialBalance");
  const initialBalance = raw ? moneyFrom(f, "initialBalance", str(f, "currency") === "USD" ? "USD" : "IDR") : 0;
  if (initialBalance === null) return { error: "Saldo awal nggak kebaca." };
  const maturityRaw = str(f, "maturityOn");
  let maturity = maturityRaw === "" ? null : validIsoDate(maturityRaw);
  if (maturityRaw !== "" && !maturity) return { error: "Tanggal jatuh tempo nggak valid." };
  const rateRaw = str(f, "interestRate");
  const rate = rateRaw === "" ? null : parseRate(rateRaw);
  if (rateRaw !== "" && rate === null) return { error: "Bunga harus angka 0-100, misal 6 atau 6,5." };
  const aliases = splitList(str(f, "aliases"));
  const currency = str(f, "currency") === "USD" ? "USD" : "IDR";

  // Deposit schedule.
  const startRaw = str(f, "startOn");
  let startOn = startRaw === "" ? null : validIsoDate(startRaw);
  if (type === "deposit" && startRaw !== "" && !startOn) return { error: "Tanggal mulai nggak valid." };
  const tenorRaw = str(f, "tenorMonths");
  const tenorMonths = tenorRaw === "" ? null : Number(tenorRaw);
  if (type === "deposit" && tenorMonths !== null && !(Number.isInteger(tenorMonths) && tenorMonths >= 1 && tenorMonths <= MAX_TENOR_MONTHS)) {
    return { error: `Tenor harus 1-${MAX_TENOR_MONTHS} bulan.` };
  }
  const interestSchedule = str(f, "interestSchedule") === "monthly" ? "monthly" : "maturity";
  const taxRaw = str(f, "interestTax");
  const interestTax = taxRaw === "" ? DEFAULT_INTEREST_TAX : parseRate(taxRaw);
  if (type === "deposit" && interestTax === null) return { error: "Pajak harus angka 0-100." };
  const aro = f.get("aro") === "on";
  const amountRaw = str(f, "interestAmount");
  const interestAmount = amountRaw === "" ? null : moneyFrom(f, "interestAmount", currency);
  if (type === "deposit" && amountRaw !== "" && (interestAmount === null || interestAmount <= 0)) {
    return { error: "Nominal bunga nggak kebaca." };
  }
  const id = int(f, "id");
  const accs = await listAllAccounts(user.id);
  const existing = accs.find((a) => a.id === id);
  const payoutAccountId = int(f, "payoutAccountId");
  if (type === "deposit" && payoutAccountId !== null) {
    const target = accs.find((a) => a.id === payoutAccountId);
    if (!target || target.id === id || target.type !== "bank" || target.currency !== currency) {
      return { error: "Rekening penerima bunga harus akun bank dengan mata uang yang sama." };
    }
  }
  let interestPaidThrough: string | null = null;
  if (type === "deposit" && startOn && tenorMonths) {
    maturity ??= addMonths(startOn, tenorMonths);
    if (maturity <= startOn) return { error: "Jatuh tempo harus sesudah tanggal mulai." };
    const today = todayJakarta();
    // Also true when interest was off before (archived, or nothing to calculate), so that turning it
    // back on doesn't log old payments. An untouched schedule is left alone so the cron can catch up.
    const changed =
      !existing ||
      existing.startOn !== startOn ||
      existing.tenorMonths !== tenorMonths ||
      existing.maturityOn !== maturity ||
      existing.interestSchedule !== interestSchedule ||
      existing.aro !== aro ||
      existing.archived ||
      (existing.interestRate === null && existing.interestAmount === null);
    if (aro && changed) {
      const term = currentTerm({ startOn, tenorMonths, maturityOn: maturity, interestSchedule }, today);
      startOn = term.startOn;
      maturity = term.maturityOn;
    }
    interestPaidThrough = paidThroughAfterSave(existing?.interestPaidThrough ?? null, changed, today);
  }

  const deposit = type === "deposit";
  const input = {
    name,
    type,
    currency: currency as Currency,
    risk: (type === "investment" || type === "deposit") && isRisk(str(f, "risk")) ? (str(f, "risk") as Risk) : null,
    interestRate: deposit ? rate : null,
    maturityOn: deposit ? maturity : null,
    startOn: deposit ? startOn : null,
    tenorMonths: deposit ? tenorMonths : null,
    aro: deposit && aro,
    interestSchedule: interestSchedule as InterestSchedule,
    interestTax: interestTax ?? DEFAULT_INTEREST_TAX,
    interestAmount: deposit ? interestAmount : null,
    payoutAccountId: deposit ? payoutAccountId : null,
    interestPaidThrough,
    aliases,
    initialBalance,
    isDefault: f.get("isDefault") === "on",
    archived: f.get("archived") === "on",
  };
  if (input.isDefault && input.archived) return { error: "Akun default nggak bisa diarsipkan." };
  try {
    if (id) await updateAccount(user.id, id, input);
    else await createAccount(user.id, input);
  } catch (e) {
    if (isUniqueViolation(e)) return { error: `Akun "${name}" udah ada.` };
    throw e;
  }
  refresh();
  return { ok: true };
}

export async function saveCategory(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const name = str(f, "name");
  if (!name) return { error: "Nama kategori wajib diisi." };
  const icon = str(f, "icon");
  const keywords = splitList(str(f, "keywords"));
  const archived = f.get("archived") === "on";
  const id = int(f, "id");
  try {
    if (id) {
      await updateCategory(user.id, id, { name, icon, keywords, archived });
    } else {
      const kind = str(f, "kind");
      if (kind !== "expense" && kind !== "income") return { error: "Jenis kategori nggak valid." };
      await createCategory(user.id, { name, kind, icon, keywords, archived });
    }
  } catch (e) {
    if (isUniqueViolation(e)) return { error: `Kategori "${name}" udah ada.` };
    throw e;
  }
  refresh();
  return { ok: true };
}

export async function saveBalances(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const takenOn = str(f, "takenOn");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(takenOn)) return { error: "Tanggal nggak valid." };
  const accs = await listAllAccounts(user.id);
  const items: { accountId: number; balance: number }[] = [];
  for (const [key] of f.entries()) {
    const m = key.match(/^bal_(\d+)$/);
    if (!m || !str(f, key)) continue;
    const accountId = Number(m[1]);
    if (!accs.some((a) => a.id === accountId)) return { error: "Akun nggak valid." };
    const value = moneyFrom(f, key, accs.find((a) => a.id === accountId)?.currency ?? "IDR");
    if (value === null) return { error: `Saldo "${str(f, key)}" nggak kebaca.` };
    items.push({ accountId, balance: value });
  }
  if (items.length === 0) return { error: "Isi minimal satu saldo." };
  await saveSnapshots(user.id, takenOn, items);
  refresh();
  return { ok: true };
}

export async function removeSnapshot(f: FormData) {
  const user = await requireUser();
  const id = int(f, "id");
  if (id) await deleteSnapshot(user.id, id);
  refresh();
}

/** Logs one balance check's unrecorded money as a transaction, so the difference becomes zero. */
export async function settleUnrecorded(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const accountId = int(f, "accountId");
  const categoryId = int(f, "categoryId");
  const takenOn = str(f, "takenOn");
  const [book, cats] = await Promise.all([loadBalanceBook(user.id), listAllCategories(user.id)]);
  const part = book.unrecorded().find((u) => u.accountId === accountId && u.takenOn === takenOn);
  // The amount comes from the server. A stale page (or a second click) must not log it twice.
  if (!part || part.diff === 0 || part.diff !== Number(str(f, "diff"))) {
    refresh();
    return { error: "Selisihnya udah berubah. Muat ulang halaman, terus cek lagi." };
  }
  const type = part.diff > 0 ? "income" : "expense";
  if (!cats.some((c) => c.id === categoryId && c.kind === type)) return { error: "Kategori nggak valid." };
  await createTransaction(user.id, {
    type,
    amount: Math.abs(part.diff),
    toAmount: null,
    occurredOn: part.takenOn,
    accountId: part.accountId,
    toAccountId: null,
    categoryId,
    note: "Penyesuaian saldo",
  });
  refresh();
  return { ok: true };
}

// Exchange rates are shared by every user, so only the owner may change them.
async function requireOwner() {
  const user = await requireUser();
  return user.telegramId !== null && isOwner(user.telegramId);
}

export async function saveFxRate(_prev: FormState, f: FormData): Promise<FormState> {
  if (!(await requireOwner())) return { error: "Cuma owner yang bisa ngubah kurs." };
  const rateOn = str(f, "rateOn");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rateOn)) return { error: "Tanggal nggak valid." };
  const rate = extractAmount(str(f, "usdIdr")).amount ?? Number(str(f, "usdIdr").replace(/\./g, "").replace(",", "."));
  if (!rate || rate < 1000 || rate > 100000) return { error: "Kurs nggak masuk akal (contoh: 16300)." };
  await saveRate(rateOn, rate, "manual");
  refresh();
  return { ok: true };
}

export async function removeFxRate(f: FormData) {
  if (!(await requireOwner())) return;
  const rateOn = str(f, "rateOn");
  if (rateOn) await deleteRate(rateOn);
  refresh();
}

export async function saveBudget(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const categoryId = int(f, "categoryId");
  if (!categoryId) return { error: "Kategori nggak valid." };
  const raw = str(f, "limit");
  const limit = raw ? moneyFrom(f, "limit", "IDR") : null;
  if (raw && (!limit || limit <= 0)) return { error: "Nominal nggak kebaca." };
  await setBudget(user.id, categoryId, limit);
  refresh();
  return { ok: true };
}

export async function saveRecurring(_prev: FormState, f: FormData): Promise<FormState> {
  const user = await requireUser();
  const rawType = str(f, "type");
  if (rawType !== "expense" && rawType !== "income") return { error: "Tipe nggak valid." };
  const type: "expense" | "income" = rawType;
  const accountId = int(f, "accountId");
  const categoryId = int(f, "categoryId");
  if (!accountId) return { error: "Pilih akun." };
  if (!categoryId) return { error: "Pilih kategori." };
  const day = int(f, "dayOfMonth");
  if (!day || day > 31) return { error: "Tanggal harus 1 sampai 31." };
  const [accs, cats] = await Promise.all([listAllAccounts(user.id), listAllCategories(user.id)]);
  if (!accs.some((a) => a.id === accountId)) return { error: "Akun nggak valid." };
  if (!cats.some((c) => c.id === categoryId)) return { error: "Kategori nggak valid." };
  const currency = accs.find((a) => a.id === accountId)?.currency ?? "IDR";
  const amount = moneyFrom(f, "amount", currency);
  if (!amount || amount <= 0) return { error: "Nominal nggak kebaca." };
  const input = { type, amount, accountId, categoryId, note: str(f, "note"), dayOfMonth: day, active: f.get("active") === "on" };
  const id = int(f, "id");
  if (id) await updateRecurring(user.id, id, input);
  else await createRecurring(user.id, { ...input, active: true }, todayJakarta());
  refresh();
  return { ok: true };
}

export async function removeRecurring(f: FormData) {
  const user = await requireUser();
  const id = int(f, "id");
  if (id) await deleteRecurring(user.id, id);
  refresh();
}
