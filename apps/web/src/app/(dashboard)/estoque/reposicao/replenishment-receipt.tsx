"use client";

import { useId, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { productCategoryLabels } from "@/lib/products/format";
import type { getSupplierRestock } from "@/lib/inventory-suppliers/restock";
import { REPLENISHMENT_BATCH_LIMIT } from "@/lib/products/replenishment-receipt";
import { receiveReplenishment } from "./receive-replenishment";

type Row = Pick<ReturnType<typeof getSupplierRestock>[number],
  "id" | "model_name" | "category" | "stock_quantity" | "minimum_stock" | "replenishment_extra" | "suggested" | "updated_at">;
type Scope = { category: string; supplierId: string; withoutSupplier: boolean; search: string };
type Request = { operationId: string; owner: string; scope: Scope; items: {
  id: string; quantity: number; stock: number; minimum: number; extra: number;
  category: Row["category"]; updated_at: string | null;
}[] };
const secondary = "min-h-11 rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold text-body focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";
const primary = "min-h-11 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";

const storageEvent = "inventory-replenishment-receipt";
const serverSnapshot = () => null;
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(storageEvent, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(storageEvent, listener);
  };
}

export function ReplenishmentReceipt({ rows, totalRows, scope, label, owner }: { rows: Row[]; totalRows: number; scope: Scope; label: string; owner: string }) {
  const key = `inventory-replenishment:${owner}`;
  const saved = useSyncExternalStore(subscribe, () => {
    try { return window.localStorage.getItem(key); }
    catch { return null; }
  }, serverSnapshot);
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const request = useRef<Request | null>(null);
  const title = useId();
  const [draft, setDraft] = useState<{ row: Row; selected: boolean; amount: string }[]>([]);
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [recovered, setRecovered] = useState<Request | null>(null);
  const [success, setSuccess] = useState("");
  const selected = draft.filter((item) => item.selected);
  const units = selected.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const resolved = selected.filter(({ row, amount }) => row.stock_quantity + Number(amount) > row.minimum_stock).length;
  const valid = selected.length > 0 && selected.every(({ row, amount }) => {
    const n = Number(amount);
    return Number.isInteger(n) && n > 0 && n <= 2147483647 && row.stock_quantity + n <= 2147483647;
  });

  function open() {
    request.current = null;
    setStorageError("");
    setRecovered(null);
    if (saved) {
      try {
        const recovered = JSON.parse(saved) as Request;
        if (recovered.owner !== owner || !recovered.operationId || !Array.isArray(recovered.items)) throw new Error();
        request.current = recovered;
        setRecovered(recovered);
      } catch {
        setStorageError("Não foi possível recuperar os dados do lote anterior.");
        return;
      }
      setDraft([]);
      setError("Há um lote sem resposta confirmada. Reenvie a seleção original para verificar o resultado.");
      setConflict(false);
      setRetry(true);
      dialog.current?.showModal();
      return;
    }
    setDraft(rows.map((row) => ({ row, selected: true, amount: String(row.suggested) })));
    setError("");
    setSuccess("");
    setConflict(false);
    setRetry(false);
    dialog.current?.showModal();
  }

  function close() {
    if (busy.current) return;
    dialog.current?.close();
    if (conflict) router.refresh();
  }

  async function confirm() {
    if (busy.current || conflict || (!retry && !valid)) return;
    request.current ??= {
      operationId: crypto.randomUUID(), owner, scope,
      items: selected.map(({ row, amount }) => ({
        id: row.id, category: row.category, quantity: Number(amount),
        stock: row.stock_quantity, minimum: row.minimum_stock,
        extra: row.replenishment_extra, updated_at: row.updated_at ?? null
      }))
    };
    const payload = JSON.stringify(request.current);
    busy.current = true;
    setPending(true);
    setError("");
    try {
      let reserved: boolean;
      try {
        reserved = await navigator.locks.request(key, () => {
          const stored = window.localStorage.getItem(key);
          if (stored && stored !== payload) return false;
          window.localStorage.setItem(key, payload);
          return true;
        });
      } catch {
        if (!retry) request.current = null;
        setError("O navegador não conseguiu guardar o lote para reenvio seguro. Use um navegador atualizado com armazenamento habilitado.");
        return;
      }
      if (!reserved) {
        if (!retry) request.current = null;
        setError("Já existe outro lote pendente. Feche o painel e retome a confirmação anterior.");
        return;
      }
      window.dispatchEvent(new Event(storageEvent));
      const result = await receiveReplenishment(request.current);
      if (!result.retry && window.localStorage.getItem(key) === payload) {
        window.localStorage.removeItem(key);
        window.dispatchEvent(new Event(storageEvent));
      }
      if (result.success) {
        dialog.current?.close();
        request.current = null;
        setRetry(false);
        setSuccess(result.success);
        router.refresh();
      } else {
        setError(result.error ?? "Não foi possível confirmar o recebimento.");
        setConflict(Boolean(result.conflict));
        setRetry(Boolean(result.retry));
        if (!result.retry) request.current = null;
      }
    } catch {
      setError("Resultado não confirmado. Reenvie o mesmo lote para verificar sem duplicar entradas.");
      setRetry(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const oversized = totalRows > REPLENISHMENT_BATCH_LIMIT;
  return <section className="grid gap-2">
    <button type="button" className={primary + " w-fit"} disabled={!saved && (!rows.length || oversized)} onClick={open}>
      {saved ? "Retomar recebimento pendente" : "Confirmar reposição recebida"}
    </button>
    {storageError && <p role="alert" className="text-sm text-danger">{storageError}</p>}
    {oversized && <p className="text-sm text-muted">{totalRows} produtos neste filtro. Refine para até {REPLENISHMENT_BATCH_LIMIT} antes de confirmar.</p>}
    {success && <p role="status" className="text-sm text-success">{success}</p>}
    <dialog ref={dialog} aria-labelledby={title} onCancel={(event) => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-auto max-h-dvh w-full max-w-3xl overflow-hidden rounded-md border border-line bg-surface text-foreground backdrop:bg-black/50">
      <div className="grid max-h-dvh grid-rows-[auto_minmax(0,1fr)_auto]">
        <header className="grid gap-2 border-b border-line p-4">
          <h2 id={title} className="text-xl font-semibold">Revisar reposição recebida</h2>
          <p className="break-words text-sm text-muted">{recovered ? "Seleção original do lote pendente" : `${label} · ${draft.length} produtos disponíveis`}</p>
          <p className="text-sm text-body">Confirme somente os produtos que chegaram fisicamente à loja. A confirmação registra entradas reais no estoque.</p>
        </header>
        <fieldset disabled={pending || retry || conflict} className="grid min-w-0 gap-2 overflow-y-auto p-4">
          <legend className="sr-only">Produtos e quantidades recebidas</legend>
          {draft.map(({ row, selected: checked, amount }, index) => {
            const after = row.stock_quantity + Number(amount);
            return <div key={row.id} className="grid min-w-0 gap-2 rounded-md border border-line p-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <label className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                <input type="checkbox" className="mt-1 size-5" checked={checked}
                  onChange={(event) => setDraft(draft.map((item, i) => i === index ? { ...item, selected: event.target.checked } : item))} />
                <span className="min-w-0 break-words"><strong>{row.model_name}</strong><span className="block text-sm text-muted">{productCategoryLabels[row.category]} · Saldo {row.stock_quantity} · Mínimo {row.minimum_stock} · Extra {row.replenishment_extra} · Sugestão {row.suggested}</span></span>
              </label>
              <label className="grid gap-1 text-sm">Recebido<span className="sr-only"> — {row.model_name}</span>
                <input type="number" min={1} max={2147483647} step={1} value={amount} disabled={!checked} aria-invalid={checked && !(Number.isInteger(Number(amount)) && Number(amount) > 0 && Number(amount) <= 2147483647 && after <= 2147483647)}
                  className="min-h-11 w-full min-w-0 rounded border border-line-strong bg-surface px-2 focus-visible:ring-2 focus-visible:ring-focus"
                  onChange={(event) => setDraft(draft.map((item, i) => i === index ? { ...item, amount: event.target.value } : item))} />
              </label>
              {checked && <p className="text-sm sm:col-span-2">Saldo previsto: {after} un.{after <= row.minimum_stock && " · Continua na reposição"}</p>}
            </div>;
          })}
        </fieldset>
        <footer className="grid gap-2 border-t border-line p-4">
          <p aria-live="polite" className="text-sm">{recovered ? `${recovered.items.length} produtos · ${recovered.items.reduce((sum, item) => sum + item.quantity, 0)} unidades` : `${selected.length} selecionados · ${units} unidades · ${resolved} acima do mínimo · ${selected.length - resolved} ainda na reposição`}</p>
          {!valid && selected.length > 0 && <p className="text-sm text-danger">Informe quantidades inteiras positivas dentro do limite de estoque.</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={secondary} disabled={pending} onClick={close}>{conflict ? "Atualizar lista" : retry ? "Fechar" : "Cancelar"}</button>
            <button type="button" className={primary} disabled={pending || conflict || (!retry && !valid)} onClick={confirm}>
              {pending ? "Registrando…" : retry ? "Reenviar o mesmo lote" : "Confirmar recebimento"}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  </section>;
}
