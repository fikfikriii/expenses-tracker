"use client";

import { useActionState } from "react";
import { settleUnrecorded, type FormState } from "@/app/(dash)/actions";

/** Turns one account's unrecorded money into an ordinary income or expense. */
export function SettleForm({ accountId, takenOn, diff, dateLabel, amountLabel, categories, defaultCategoryId }: {
  accountId: number;
  takenOn: string;
  diff: number;
  dateLabel: string;
  amountLabel: string;
  categories: { id: number; name: string }[];
  defaultCategoryId?: number;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(settleUnrecorded, null);
  const kind = diff > 0 ? "pemasukan" : "pengeluaran";
  return (
    <details>
      <summary className="cursor-pointer text-xs text-muted hover:underline">Catat sebagai penyesuaian</summary>
      <form action={action} className="mt-2 flex flex-col gap-2">
        <input type="hidden" name="accountId" value={accountId} />
        <input type="hidden" name="takenOn" value={takenOn} />
        <input type="hidden" name="diff" value={diff} />
        <p className="text-xs text-muted">
          Bikin {kind} {amountLabel} tanggal {dateLabel}. Bisa diedit atau dihapus di halaman Transaksi.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="label">
            Kategori
            <select name="categoryId" defaultValue={defaultCategoryId} required className="input">
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <button className="btn-primary" disabled={pending}>{pending ? "Menyimpan..." : `Simpan ${kind}`}</button>
        </div>
        {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      </form>
    </details>
  );
}
