"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { saveAccount, saveCategory, type FormState } from "@/app/(dash)/actions";
import { ACCOUNT_TYPES } from "@/lib/labels";
import { formatMoney, toInputValue } from "@/lib/money";
import { addMonths, netInterest, DEFAULT_INTEREST_TAX, MAX_TENOR_MONTHS, type InterestSchedule } from "@/lib/deposit";
import { parseRate } from "@/lib/maturity";
import { ASSET_PRESETS, RISKS } from "@/lib/risk";


function Status({ state, isNew }: { state: FormState; isNew: boolean }) {
  if (state?.error) return <p className="text-sm text-red-600">{state.error}</p>;
  if (state?.ok) return <p className="text-sm text-green-600">{isNew ? "Ditambahkan ✓" : "Tersimpan ✓"}</p>;
  return null;
}

function useResetOnSuccess(state: FormState, isNew: boolean) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && isNew) ref.current?.reset();
  }, [state, isNew]);
  return ref;
}

type BankOption = { id: number; name: string; currency: "IDR" | "USD" };

export function AccountForm({ account, banks, balance }: {
  /** Accounts that can receive deposit interest. */
  banks: BankOption[];
  /** Current balance, used to show the interest estimate. */
  balance?: number;
  account?: {
    id: number; name: string; type: string; risk: string | null; interestRate: number | null; maturityOn: string | null; aliases: string[];
    startOn: string | null; tenorMonths: number | null; aro: boolean; interestSchedule: InterestSchedule;
    interestTax: number; interestAmount: number | null; payoutAccountId: number | null;
    initialBalance: number; isDefault: boolean; archived: boolean; currency: "IDR" | "USD";
  };
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveAccount, null);
  const ref = useResetOnSuccess(state, !account);
  const [type, setType] = useState(account?.type ?? "bank");
  const [risk, setRisk] = useState(account?.risk ?? "");
  const [currency, setCurrency] = useState<"IDR" | "USD">(account?.currency ?? "IDR");
  return (
    <form ref={ref} action={action} className="grid gap-3 sm:grid-cols-2">
      {account && <input type="hidden" name="id" value={account.id} />}
      <label className="label">
        Nama
        <input name="name" required defaultValue={account?.name} placeholder="BCA" className="input" />
      </label>
      <label className="label">
        Tipe
        <select name="type" value={type} onChange={(e) => {
            setType(e.target.value);
            if (e.target.value === "deposit" && !risk) setRisk("low");
          }} className="input">
          {ACCOUNT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      {(type === "investment" || type === "deposit") && (
        <>
          <label className="label">
            Jenis aset (saran risiko)
            <select
              defaultValue=""
              onChange={(e) => e.target.value && setRisk(ASSET_PRESETS[Number(e.target.value) - 1].risk)}
              className="input"
            >
              <option value="">Pilih buat ngisi otomatis...</option>
              {ASSET_PRESETS.map((p, i) => <option key={p.label} value={i + 1}>{p.label}</option>)}
            </select>
          </label>
          <label className="label">
            Tingkat risiko
            <select name="risk" value={risk} onChange={(e) => setRisk(e.target.value)} className="input">
              <option value="">Belum diklasifikasi</option>
              {RISKS.map((r) => <option key={r.value} value={r.value}>{r.icon} {r.label}</option>)}
            </select>
          </label>
        </>
      )}
      {type === "deposit" && (
        <DepositFields key={`${account?.startOn}-${account?.maturityOn}`} account={account} banks={banks.filter((b) => b.id !== account?.id && b.currency === currency)} balance={balance} currency={currency} />
      )}
      <label className="label">
        Mata uang
        <select name="currency" value={currency} onChange={(e) => setCurrency(e.target.value as "IDR" | "USD")} className="input">
          <option value="IDR">IDR (Rupiah)</option>
          <option value="USD">USD (Dolar)</option>
        </select>
      </label>
      <label className="label">
        Saldo awal (sebelum cek saldo pertama)
        <input
          name="initialBalance"
          inputMode="decimal"
          defaultValue={account ? toInputValue(account.initialBalance, account.currency) : ""}
          placeholder="0 / 1,5jt"
          className="input"
        />
      </label>
      <label className="label">
        Alias buat bot (pisah koma)
        <input
          name="aliases"
          defaultValue={account?.aliases.join(", ")}
          placeholder="bca, mbca"
          className="input"
        />
      </label>
      <div className="flex flex-wrap items-center gap-4 text-sm sm:col-span-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="isDefault" defaultChecked={account?.isDefault} /> Akun default
        </label>
        {account && (
          <label className="flex items-center gap-2">
            <input type="checkbox" name="archived" defaultChecked={account.archived} /> Arsipkan
          </label>
        )}
        <button className="btn-primary" disabled={pending}>
          {pending ? "Menyimpan..." : account ? "Simpan" : "Tambah akun"}
        </button>
        <Status state={state} isNew={!account} />
      </div>
    </form>
  );
}

function DepositFields({ account, banks, balance, currency }: {
  account?: Parameters<typeof AccountForm>[0]["account"];
  banks: BankOption[];
  balance?: number;
  currency: "IDR" | "USD";
}) {
  const [rate, setRate] = useState(String(account?.interestRate ?? ""));
  const [startOn, setStartOn] = useState(account?.startOn ?? "");
  const [tenor, setTenor] = useState(String(account?.tenorMonths ?? ""));
  const [maturity, setMaturity] = useState(account?.maturityOn ?? "");
  const [schedule, setSchedule] = useState<InterestSchedule>(account?.interestSchedule ?? "maturity");
  const [tax, setTax] = useState(String(account?.interestTax ?? DEFAULT_INTEREST_TAX));

  const months = (v: string) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= MAX_TENOR_MONTHS ? n : null;
  };
  /** Refills the maturity date when the start or tenor changes. It stays editable. */
  const fillMaturity = (start: string, t: string) => {
    const n = months(t);
    if (/^\d{4}-\d{2}-\d{2}$/.test(start) && n) setMaturity(addMonths(start, n));
  };

  const yearly = parseRate(rate);
  const taxRate = tax.trim() === "" ? DEFAULT_INTEREST_TAX : parseRate(tax);
  const perPayment = schedule === "monthly" ? 1 : months(tenor);
  const estimate =
    balance !== undefined && balance > 0 && yearly !== null && taxRate !== null && perPayment
      ? formatMoney(netInterest(balance, yearly, perPayment, taxRate), currency)
      : null;

  return (
    <>
      <label className="label">
        Tanggal mulai
        <input
          type="date"
          name="startOn"
          value={startOn}
          onChange={(e) => { setStartOn(e.target.value); fillMaturity(e.target.value, tenor); }}
          className="input"
        />
      </label>
      <label className="label">
        Tenor (bulan)
        <input
          name="tenorMonths"
          inputMode="numeric"
          value={tenor}
          onChange={(e) => { setTenor(e.target.value); fillMaturity(startOn, e.target.value); }}
          placeholder="1 / 3 / 6 / 12"
          className="input"
        />
      </label>
      <label className="label">
        Jatuh tempo (terisi otomatis, bisa diubah)
        <input type="date" name="maturityOn" value={maturity} onChange={(e) => setMaturity(e.target.value)} className="input" />
      </label>
      <label className="label">
        Bunga per tahun (%)
        <input name="interestRate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="6 / 6,5" className="input" />
      </label>
      <label className="label">
        Bunga dibayar
        <select name="interestSchedule" value={schedule} onChange={(e) => setSchedule(e.target.value as InterestSchedule)} className="input">
          <option value="maturity">Saat jatuh tempo</option>
          <option value="monthly">Tiap bulan</option>
        </select>
      </label>
      <label className="label">
        Pajak bunga (%)
        <input name="interestTax" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="20" className="input" />
      </label>
      <label className="label">
        Nominal bunga bersih per pembayaran
        <input
          name="interestAmount"
          inputMode="decimal"
          defaultValue={account?.interestAmount != null ? toInputValue(account.interestAmount, account.currency) : ""}
          placeholder={estimate ? `otomatis: ±${estimate}` : "otomatis dari saldo"}
          className="input"
        />
        <span className="text-xs font-normal text-muted">Kosongin biar dihitung otomatis. Isi kalau angka dari bank beda.</span>
      </label>
      <label className="label">
        Bunga masuk ke
        <select name="payoutAccountId" defaultValue={account?.payoutAccountId ?? ""} className="input">
          <option value="">Deposito ini (nambah pokok)</option>
          {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="aro" defaultChecked={account?.aro} /> ARO (diperpanjang otomatis pas jatuh tempo)
      </label>
      <p className="text-xs text-muted sm:col-span-2">
        Kalau tanggal mulai, tenor, dan bunga (atau nominalnya) keisi, bunga dicatat otomatis sebagai pemasukan di tanggal bayar.
        Pembayaran sebelum hari ini nggak dibuat.
      </p>
    </>
  );
}

export function CategoryForm({ category, kind }: {
  category?: { id: number; name: string; icon: string; keywords: string[]; archived: boolean };
  kind?: "expense" | "income";
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveCategory, null);
  const ref = useResetOnSuccess(state, !category);
  return (
    <form ref={ref} action={action} className="flex flex-wrap items-end gap-2">
      {category && <input type="hidden" name="id" value={category.id} />}
      {!category && <input type="hidden" name="kind" value={kind} />}
      <label className="label w-16">
        Ikon
        <input name="icon" defaultValue={category?.icon} placeholder="🍜" className="input text-center" />
      </label>
      <label className="label min-w-40 flex-1">
        Nama
        <input name="name" required defaultValue={category?.name} placeholder="Nama kategori" className="input" />
      </label>
      <label className="label min-w-48 flex-[2]">
        Kata kunci (pisah koma)
        <input
          name="keywords"
          defaultValue={category?.keywords.join(", ")}
          placeholder={category ? "opsional" : "latte, starbucks"}
          className="input"
        />
      </label>
      {category && (
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" name="archived" defaultChecked={category.archived} /> Arsip
        </label>
      )}
      <button className={category ? "btn" : "btn-primary"} disabled={pending}>
        {pending ? "..." : category ? "Simpan" : "Tambah"}
      </button>
      <div className="basis-full"><Status state={state} isNew={!category} /></div>
    </form>
  );
}
