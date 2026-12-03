"use client";

import { PackagePlus, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { formatCurrencyBRL, getSuggestedUnitPrice, productCategoryLabels, type ProductCategory } from "@/lib/products/format";
import { searchOutflowProducts, type OutflowProduct } from "./actions";
import { CreateTemplateForm } from "./product-model-template-manager";

type SearchResult = Awaited<ReturnType<typeof searchOutflowProducts>>;
const searchError = "Não foi possível concluir a pesquisa. Tente novamente.";

export function OutflowProductPicker({
  query, onQueryChange, selected, onSelect, onClear, onCreate, searchInput, disabled
}: {
  query: string;
  onQueryChange: (value: string) => void;
  selected: OutflowProduct | null;
  onSelect: (product: OutflowProduct) => void;
  onClear: () => void;
  onCreate: (name: string) => void;
  searchInput: RefObject<HTMLInputElement | null>;
  disabled: boolean;
}) {
  const statusId = useId();
  const term = query.trim();
  const [response, setResponse] = useState<{ term: string; result: SearchResult } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!term || disabled) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      let result: SearchResult;
      try {
        result = await searchOutflowProducts(term);
      } catch {
        result = { error: searchError };
      }
      if (current) setResponse({ term, result });
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [term, retry, disabled]);

  const result = term && response?.term === term ? response.result : null;
  const products = result && "products" in result ? result.products : null;

  let status = "Pesquise pelo nome ou modelo.";
  if (term && !result) status = "Pesquisando produtos…";
  if (result && "products" in result) {
    status = result.products.length
      ? result.hasMore ? "Mostrando 20 resultados. Refine a pesquisa para encontrar outros produtos." : `${result.products.length} produto(s) encontrado(s).`
      : "Nenhum produto encontrado.";
  }

  return (
    <section className="grid min-w-0 gap-2" aria-label="Produto da saída">
      {selected && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-muted p-3">
        <div className="min-w-0 break-words">
          <p className="font-semibold text-foreground">{selected.model_name}</p>
          <p className="text-sm text-muted">{productCategoryLabels[selected.category]} · Estoque {selected.stock_quantity} un.</p>
        </div>
        <button type="button" disabled={disabled} onClick={onClear} className="min-h-11 px-2 text-sm font-semibold text-accent underline focus-visible:ring-2 focus-visible:ring-focus">
          Limpar seleção
        </button>
      </div>}
      <label className="grid min-w-0 gap-2 text-sm font-medium text-body">
        Pesquisar produto
        <span className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            ref={searchInput}
            type="search"
            autoComplete="off"
            aria-describedby={statusId}
            maxLength={120}
            disabled={disabled}
            value={query}
            placeholder="Ex.: Galaxy A17"
            onChange={(event) => {
              if (event.target.value.trim() !== term) setResponse(null);
              onQueryChange(event.target.value);
            }}
            className="h-12 w-full min-w-0 rounded-md border border-line-strong bg-surface pl-9 pr-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />
        </span>
      </label>
      {result && "error" in result ? (
        <div className="grid gap-1">
          <p id={statusId} role="alert" className="text-sm text-danger">{result.error}</p>
          <button type="button" disabled={disabled} onClick={() => {
            setResponse(null);
            setRetry((value) => value + 1);
          }} className="min-h-11 w-fit text-sm font-semibold text-accent underline focus-visible:ring-2 focus-visible:ring-focus">Tentar novamente</button>
        </div>
      ) : <p id={statusId} role="status" className="text-sm text-muted">{status}</p>}
      {products && products.length > 0 && (
        <ul aria-label="Resultados da pesquisa" className="grid max-h-60 gap-1 overflow-y-auto rounded-md border border-line p-1">
          {products.map((product) => (
            <li key={product.id} className="min-w-0">
              <button
                type="button"
                disabled={disabled}
                aria-pressed={selected?.id === product.id}
                onClick={() => onSelect(product)}
                className="grid min-h-12 w-full min-w-0 gap-1 rounded px-3 py-2 text-left text-sm text-body hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-pressed:bg-accent-soft"
              >
                <span className="break-words font-semibold text-foreground">{product.model_name}</span>
                <span>{productCategoryLabels[product.category]} · {formatCurrencyBRL(getSuggestedUnitPrice(product.category, product))} · Estoque {product.stock_quantity} un.</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {products !== null && (
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="dialog"
          onClick={() => onCreate(term)}
          className="inline-flex min-h-11 w-fit items-center gap-2 rounded-md border border-line-strong px-3 text-sm font-semibold text-accent hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <PackagePlus className="size-4" aria-hidden="true" />
          Cadastrar novo produto
        </button>
      )}
    </section>
  );
}

export function OutflowProductDrawer({ name, category, onClose, onSelect }: {
  name: string;
  category: ProductCategory;
  onClose: () => void;
  onSelect: (product: OutflowProduct, created: boolean) => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLInputElement>('input[name="model_name"]')?.focus();
    return () => element.close();
  }, []);

  function cancel() {
    if (saving.current) return;
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-xl overflow-y-auto overscroll-contain border-l border-line bg-surface p-4 text-foreground shadow-xl backdrop:bg-black/50 sm:p-6"
    >
      <h2 id={titleId} className="mb-5 text-xl font-semibold">Cadastrar novo produto</h2>
      <CreateTemplateForm inline={{
        name,
        category,
        onSavingChange: (value) => { saving.current = value; },
        onCancel: cancel,
        onSelect: (product, created) => {
          dialog.current?.close();
          onSelect(product, created);
        }
      }} />
    </dialog>
  );
}
