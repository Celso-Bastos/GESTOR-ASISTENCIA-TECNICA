"use client";

import { Search } from "lucide-react";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { productCategoryLabels } from "@/lib/products/format";
import type { getSupplierRestock } from "@/lib/inventory-suppliers/restock";
import { getReceiptLimit, getReceiptQuantity, REPLENISHMENT_BATCH_LIMIT } from "@/lib/products/replenishment-receipt";
import { checkReplenishmentReceipt, getReplenishmentReceiptNames, receiveReplenishment } from "./receive-replenishment";

type Row = Pick<ReturnType<typeof getSupplierRestock>[number],
  "id" | "model_name" | "category" | "stock_quantity" | "minimum_stock" | "replenishment_extra" | "suggested" | "updated_at">;
type Scope = { category: string; supplierId: string; withoutSupplier: boolean; search: string };
type Request = { operationId: string; owner: string; scope: Scope; items: {
  id: string; quantity: number; stock: number; minimum: number; extra: number;
  category: Row["category"]; updated_at: string | null;
}[] };
type StoredReceipt = Request & { names?: Record<string, string> };
const secondary = "min-h-11 rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold text-body focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";
const primary = "min-h-11 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";

function normalizeSearch(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim().replace(/\s+/g, " ");
}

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
  const request = useRef<StoredReceipt | null>(null);
  const title = useId();
  const description = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchResults = useId();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<{ row: Row; amount: string }[]>([]);
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [recovered, setRecovered] = useState<StoredReceipt | null>(null);
  const [recoveredNames, setRecoveredNames] = useState<Record<string, string>>({});
  const [loadingNames, setLoadingNames] = useState(false);
  const [success, setSuccess] = useState("");
  const review = draft.map(({ row, amount }) => {
    const limit = getReceiptLimit(row.suggested, row.stock_quantity);
    return { row, amount, limit, quantity: getReceiptQuantity(amount, limit) };
  });
  const received = review.flatMap(({ row, quantity }) => quantity !== null && quantity > 0 ? [{ row, quantity }] : []);
  const units = received.reduce((sum, item) => sum + item.quantity, 0);
  const expectedUnits = review.reduce((sum, item) => sum + item.row.suggested, 0);
  const full = received.filter(({ row, quantity }) => quantity === row.suggested).length;
  const absent = review.filter(({ quantity }) => quantity === 0).length;
  const hasInvalidQuantity = review.some(({ quantity }) => quantity === null);
  const valid = units > 0 && !hasInvalidQuantity;
  const categories = new Set(draft.map(({ row }) => row.category)).size;

  const term = normalizeSearch(query);
  const matchesQuery = (name: string, category: Row["category"]) =>
    !term || normalizeSearch(name).includes(term) || normalizeSearch(productCategoryLabels[category]).includes(term);

  // Search changes the rendered rows only. Validation, summary and submission use the full draft.
  const visibleReview = term ? review.filter(({ row }) => matchesQuery(row.model_name, row.category)) : review;
  const visibleRecovered = term
    ? recovered?.items.filter(({ id, category }) => matchesQuery(recoveredNames[id] ?? "", category))
    : recovered?.items;
  const visibleCount = visibleRecovered?.length ?? visibleReview.length;
  const totalCount = recovered?.items.length ?? review.length;
  const hiddenInvalid = visibleReview.filter(({ quantity }) => quantity === null).length
    < review.filter(({ quantity }) => quantity === null).length;

  function clearSearch() {
    setQuery("");
    searchInput.current?.focus();
  }

  function updateAmount(id: string, amount: string) {
    setDraft(items => items.map(item => item.row.id === id ? { ...item, amount } : item));
  }

  function showReview() {
    dialog.current?.showModal();
    heading.current?.focus();
  }

  const missingNames = recovered?.items.some(({ id }) => !recoveredNames[id]) ?? false;

  async function loadNames(receipt: StoredReceipt, names: Record<string, string>) {
    const missing = receipt.items.filter(({ id }) => !names[id]).map(({ id }) => id);
    if (!missing.length) return;

    setLoadingNames(true);
    try {
      const result = await getReplenishmentReceiptNames(owner, missing);
      if (request.current === receipt) setRecoveredNames({ ...names, ...result });
    } catch {
      // Keep re-send blocked until every item can be identified.
    } finally {
      if (request.current === receipt) setLoadingNames(false);
    }
  }

  function open() {
    setQuery("");
    request.current = null;
    setStorageError("");
    setRecovered(null);
    setRecoveredNames({});
    setLoadingNames(false);
    if (saved) {
      try {
        const recovered = JSON.parse(saved) as StoredReceipt;
        if (recovered.owner !== owner || !recovered.operationId || !Array.isArray(recovered.items)) throw new Error();
        request.current = recovered;
        setRecovered(recovered);
        const names = Object.fromEntries(rows.map(row => [row.id, row.model_name]));
        Object.assign(names, recovered.names);
        setRecoveredNames(names);
        void loadNames(recovered, names);
      } catch {
        setStorageError("Não foi possível recuperar os dados do lote anterior.");
        return;
      }
      setDraft([]);
      setError("Há um lote sem resposta confirmada. Confira os produtos antes de reenviar.");
      setConflict(false);
      setRetry(true);
      showReview();
      return;
    }
    setDraft(rows.map((row) => ({ row, amount: String(row.suggested) })));
    setError("");
    setSuccess("");
    setConflict(false);
    setRetry(false);
    showReview();
  }

  function close() {
    if (busy.current) return;
    dialog.current?.close();
    if (conflict) router.refresh();
  }

  async function confirm(readOnly = false) {
    if (busy.current || conflict) return;
    if (readOnly ? !recovered : loadingNames || missingNames || (!retry && !valid)) return;
    request.current ??= {
      operationId: crypto.randomUUID(), owner, scope,
      names: Object.fromEntries(received.map(({ row }) => [row.id, row.model_name])),
      items: received.map(({ row, quantity }) => ({
        id: row.id, category: row.category, quantity,
        stock: row.stock_quantity, minimum: row.minimum_stock,
        extra: row.replenishment_extra, updated_at: row.updated_at ?? null
      }))
    };
    const payload = JSON.stringify(request.current);
    busy.current = true;
    setPending(true);
    setError("");
    try {
      if (!readOnly) {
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
      }
      const { operationId, owner, scope, items } = request.current;
      const send = readOnly ? checkReplenishmentReceipt : receiveReplenishment;
      const result = await send({ operationId, owner, scope, items });
      if (result.success || (!readOnly && !result.retry)) {
        await navigator.locks.request(key, () => {
          if (window.localStorage.getItem(key) === payload) window.localStorage.removeItem(key);
        });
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
        setRetry(readOnly || Boolean(result.retry));
        if (!readOnly && !result.retry) request.current = null;
      }
    } catch {
      setError("Resultado não confirmado. Consulte o registro ou retome o mesmo lote.");
      setRetry(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const oversized = totalRows > REPLENISHMENT_BATCH_LIMIT;
  return <section className="grid gap-2">
    <button type="button" aria-haspopup="dialog" className={primary + " w-fit"} disabled={!saved && (!rows.length || oversized)} onClick={open}>
      {saved ? "Retomar recebimento pendente" : "Confirmar reposição"}
    </button>
    {storageError && <p role="alert" className="text-sm text-danger">{storageError}</p>}
    {oversized && <p className="text-sm text-muted">{totalRows} produtos neste filtro. Refine para até {REPLENISHMENT_BATCH_LIMIT} antes de confirmar.</p>}
    {success && <p role="status" className="text-sm text-success">{success}</p>}
    <dialog ref={dialog} aria-labelledby={title} aria-describedby={description} onCancel={(event) => { event.preventDefault(); close(); }}
      className="fixed inset-0 m-auto max-h-[95dvh] w-[calc(100%-1rem)] max-w-3xl overflow-hidden rounded-md border border-line bg-surface text-foreground backdrop:bg-black/50 [@media(max-height:480px)]:overflow-y-auto">
      <div className="grid max-h-[95dvh] grid-rows-[auto_minmax(0,1fr)_auto] [@media(max-height:480px)]:max-h-none [@media(max-height:480px)]:grid-rows-[auto_auto_auto]">
        <header className="grid gap-1 border-b border-line px-3 py-2 sm:p-4">
          <h2 id={title} ref={heading} tabIndex={-1} className="text-lg font-semibold">Conferir reposição recebida</h2>
          <p className="text-sm text-muted [overflow-wrap:anywhere]">{recovered ? "Seleção original do lote pendente" : `${label} · ${draft.length} produtos · ${categories} categorias`}</p>
          <p id={description} className="text-sm text-body">{recovered
            ? "Confira o lote original antes de reenviá-lo."
            : "Confira os produtos recebidos. Informe 0 para os que não chegaram ou ajuste a quantidade quando o recebimento for parcial."}</p>
          {!recovered && <p className="text-sm text-muted">Os valores iniciais presumem recebimento integral. Registre excedentes pela entrada normal de estoque.</p>}
          {totalCount > 0 && <>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Pesquisar produto ou modelo</span>
                <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
                <input ref={searchInput} type="search" autoComplete="off" maxLength={120}
                  className="min-h-11 w-full min-w-0 rounded-md border border-line-strong bg-surface pl-9 pr-3 text-base text-foreground focus-visible:ring-2 focus-visible:ring-focus [&::-webkit-search-cancel-button]:hidden"
                  placeholder="Pesquisar produto ou modelo..." value={query} aria-describedby={searchResults}
                  onChange={(event) => setQuery(event.target.value)} />
              </label>
              {query && <button type="button" className="min-h-11 text-sm text-accent underline focus-visible:ring-2 focus-visible:ring-focus"
                onClick={clearSearch}>Limpar pesquisa</button>}
            </div>
            <p id={searchResults} role="status" className="text-sm text-muted">Exibindo {visibleCount} de {totalCount} produtos</p>
          </>}
        </header>
        <fieldset disabled={pending || retry || conflict} className="grid min-w-0 content-start gap-2 overflow-y-auto p-3 sm:p-4">
          <legend className="sr-only">Produtos e quantidades recebidas</legend>
          {loadingNames && <p role="status" className="text-sm">Carregando nomes dos produtos…</p>}
          {term && visibleCount === 0 && <p role="status" className="text-sm text-muted">Nenhum produto encontrado nesta reposição.</p>}
          {visibleRecovered?.map(({ id, category, quantity }) => <p key={id} className="text-sm [overflow-wrap:anywhere]">
            {recoveredNames[id] ?? id} · {productCategoryLabels[category]} · {quantity} un.
          </p>)}
          {visibleReview.map(({ row, amount, quantity, limit }) => {
            const fieldId = `${title}-quantity-${row.id}`;
            const errorId = `${fieldId}-error`;
            return <div key={row.id} className="grid min-w-0 gap-2 rounded-md border border-line p-3 sm:grid-cols-[minmax(0,1fr)_13rem]">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <strong>{row.model_name}</strong>
                <p className="text-sm text-muted">{productCategoryLabels[row.category]} · Saldo {row.stock_quantity} · Mínimo {row.minimum_stock}</p>
                <p className="text-sm">Previsto: {row.suggested} un.</p>
              </div>
              <div className="grid min-w-0 gap-1">
                <label htmlFor={fieldId} className="text-sm">Recebido<span className="sr-only"> — {row.model_name}</span></label>
                <input id={fieldId} type="number" inputMode="numeric" min={0} max={limit} step={1} value={amount}
                  aria-invalid={quantity === null} aria-describedby={quantity === null ? errorId : undefined}
                  className="min-h-11 w-full min-w-0 rounded border border-line-strong bg-surface px-2 focus-visible:ring-2 focus-visible:ring-focus"
                  onChange={(event) => updateAmount(row.id, event.target.value)} />
                {quantity === null && <p id={errorId} className="text-sm text-danger">Informe um inteiro de 0 a {limit}.</p>}
                <div className="flex flex-wrap gap-x-3 text-sm">
                  <button type="button" className="min-h-11 text-accent underline" onClick={() => updateAmount(row.id, "0")}>Não chegou<span className="sr-only"> — {row.model_name}</span></button>
                  <button type="button" className="min-h-11 text-accent underline disabled:opacity-50" disabled={row.suggested > limit} onClick={() => updateAmount(row.id, String(row.suggested))}>Restaurar previsto<span className="sr-only"> — {row.model_name}</span></button>
                </div>
              </div>
            </div>;
          })}
        </fieldset>
        <footer className="grid max-h-[42dvh] gap-2 overflow-y-auto border-t border-line p-3 sm:p-4 [@media(max-height:480px)]:max-h-none">
          <div aria-live="polite" className="text-sm">
            <h3 className="font-semibold">Resumo do recebimento</h3>
            {recovered ? <p>{recovered.items.length} produtos · {recovered.items.reduce((sum, item) => sum + item.quantity, 0)} unidades</p> : <>
              <p>Produtos previstos: {draft.length} · A receber: {received.length} · Integrais: {full} · Parciais: {received.length - full} · Não recebidos: {absent}</p>
              <p>Unidades previstas: {expectedUnits} · Recebidas: {hasInvalidQuantity ? "—" : units} · Não recebidas: {hasInvalidQuantity ? "—" : expectedUnits - units}</p>
            </>}
          </div>
          {recovered && missingNames && !loadingNames && <>
            <p role="status" className="text-sm text-danger">Identifique todos os produtos antes de reenviar. Você pode consultar se o lote já foi registrado.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondary} disabled={pending} onClick={() => loadNames(recovered, recoveredNames)}>Tentar carregar nomes</button>
              <button type="button" className={secondary} disabled={pending} onClick={() => confirm(true)}>Consultar registro do lote</button>
            </div>
          </>}
          {term && hiddenInvalid && <p role="status" className="text-sm text-danger">Há quantidades inválidas em produtos ocultos pela busca. Limpe a pesquisa para revisá-las.</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={secondary} disabled={pending} onClick={close}>{conflict ? "Atualizar lista" : retry ? "Fechar" : "Cancelar"}</button>
            <button type="button" className={primary} disabled={pending || conflict || loadingNames || missingNames || (!retry && !valid)} onClick={() => confirm()}>
              {pending ? "Aguarde…" : retry ? "Reenviar o mesmo lote" : `Confirmar recebimento — ${units} ${units === 1 ? "unidade" : "unidades"}`}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  </section>;
}
