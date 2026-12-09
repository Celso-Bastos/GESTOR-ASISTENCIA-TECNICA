"use client";

import { Archive, Lock, Plus, Save, Search, Trash2 } from "lucide-react";
import { useActionState, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import {
  getProductCategoryBasePrice,
  productCategories,
  productCategoryLabels,
  type ProductCategory
} from "@/lib/products/format";
import {
  createProductModelTemplateAction,
  deleteProductModelTemplateAction,
  disableProductModelTemplateAction,
  updateProductModelTemplateAction,
  type OutflowProduct,
  type ProductActionState,
  type ProductModelTemplate
} from "./actions";
import { MoneyDisplay } from "./money-display";
import { ProductCategoryBadge } from "./product-category-badge";
import Link from "next/link";

type ProductModelTemplateManagerProps = {
  templates: ProductModelTemplate[];
};

const initialState: ProductActionState = {};

const reusableFields = {
  category: "Categoria",
  default_price: "Valor do modelo",
  initial_stock: "Estoque inicial",
  minimum_stock: "Estoque mínimo",
  replenishment_extra: "Reposição extra",
  unit_cost: "Custo unitário"
};

type ReusableField = keyof typeof reusableFields;

const reusableFieldNames = Object.keys(reusableFields) as ReusableField[];

const reusableDefaults: Record<ReusableField, string> = {
  category: "screen_protector",
  default_price: "",
  initial_stock: "0",
  minimum_stock: "0",
  replenishment_extra: "0",
  unit_cost: ""
};

function LockIndicator({ shown }: { shown?: boolean }) {
  return shown ? <span className="text-xs font-normal text-muted"> · Travado</span> : null;
}

function StockFields({
  template,
  category,
  lockedFields,
  values,
  fieldError,
  errorId,
  expand
}: {
  template?: ProductModelTemplate;
  category?: ProductCategory;
  lockedFields?: ReadonlySet<ReusableField>;
  values?: ProductActionState["values"];
  fieldError?: string;
  errorId?: string;
  expand?: boolean;
}) {
  const inputClass = "h-12 min-w-0 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none focus:ring-2 focus:ring-focus";
  const errorProps = (field: string) => fieldError === field ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return <details open={expand || undefined} className="rounded-md border border-line p-3 sm:col-span-2">
    <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-body">Estoque</summary>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      {(category ?? template?.category) === "cell_phone" && <>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="phone_stock_controlled" defaultChecked={template?.phone_stock_controlled ?? Boolean(values?.phone_stock_controlled)} />
          Controlar estoque deste celular
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="phone_replenishment_enabled" defaultChecked={template?.phone_replenishment_enabled ?? Boolean(values?.phone_replenishment_enabled)} />
          Incluir nas sugestões de reposição
        </label>
      </>}
      {!template && <label className="grid gap-2 text-sm text-body"><span>Estoque inicial (opcional)<LockIndicator shown={lockedFields?.has("initial_stock")} /></span><input {...errorProps("initial_stock")} name="initial_stock" type="number" step={1} min={0} max={2147483647} defaultValue={String(values?.initial_stock ?? 0)} className={inputClass} /></label>}
      <label className="grid gap-2 text-sm text-body"><span>Estoque mínimo<LockIndicator shown={lockedFields?.has("minimum_stock")} /></span><input {...errorProps("minimum_stock")} name="minimum_stock" type="number" step={1} min={0} max={2147483647} defaultValue={template?.minimum_stock ?? String(values?.minimum_stock ?? 0)} className={inputClass} /></label>
      <label className="grid gap-2 text-sm text-body">
        <span>Reposição extra<LockIndicator shown={lockedFields?.has("replenishment_extra")} /></span>
        <input
          {...errorProps("replenishment_extra")}
          name="replenishment_extra"
          type="number"
          step={1}
          min={0}
          max={2147483647}
          defaultValue={template?.replenishment_extra ?? String(values?.replenishment_extra ?? 0)}
          className={inputClass}
        />
        <span className="text-xs text-muted">Quantidade adicional sugerida para compra quando o estoque atingir o mínimo.</span>
      </label>
      <label className="grid gap-2 text-sm text-body"><span>Custo unitário (opcional)<LockIndicator shown={lockedFields?.has("unit_cost")} /></span><input {...errorProps("unit_cost")} name="unit_cost" inputMode="decimal" defaultValue={values ? String(values.unit_cost ?? "") : String(template?.unit_cost ?? "").replace(".", ",")} placeholder="4,00" className={inputClass} /></label>
      {template && (template.category !== "cell_phone" || template.phone_stock_controlled) && <p className="text-sm text-muted sm:col-span-2">Saldo atual: {template.stock_quantity} un. Para mudar a quantidade, use <Link className="text-accent underline" href={`/estoque/${template.id}?tipo=adjustment`}>Ajustar estoque</Link>.</p>}
    </div>
  </details>;
}

function StateMessage({ state, id }: { state: ProductActionState; id?: string }) {
  const message = state.error || state.success;

  if (!message) {
    return null;
  }

  return (
    <p
      id={id}
      role={state.error ? "alert" : "status"}
      className={
        state.error
          ? "rounded-md border border-danger-line bg-danger-soft px-3 py-2 text-sm text-danger"
          : "rounded-md border border-success-line bg-success-soft px-3 py-2 text-sm text-success"
      }
    >
      {message}
    </p>
  );
}

function CategorySelect({
  name = "category",
  onChange,
  value,
  errorId
}: {
  name?: string;
  onChange: (value: ProductCategory) => void;
  value: ProductCategory;
  errorId?: string;
}) {
  return (
    <select
      className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
      name={name}
      aria-invalid={errorId ? true : undefined}
      aria-describedby={errorId}
      onChange={(event) => onChange(event.target.value as ProductCategory)}
      value={value}
    >
      {productCategories.map((category) => (
        <option key={category} value={category}>
          {productCategoryLabels[category]}
        </option>
      ))}
    </select>
  );
}

function CategoryBasePriceText({ category }: { category: ProductCategory }) {
  const basePrice = getProductCategoryBasePrice(category);

  return (
    <p className="text-xs font-medium text-subtle">
      Valor base da categoria:{" "}
      {basePrice === null ? (
        "sem valor definido"
      ) : (
        <MoneyDisplay value={basePrice} />
      )}
    </p>
  );
}

const secondaryButtonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold text-body hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";

const subscribeToHydration = () => () => {};
const getClientHydration = () => true;
const getServerHydration = () => false;

type InlineProductCreation = {
  name: string;
  category: ProductCategory;
  onSelect: (product: OutflowProduct, created: boolean) => void;
  onCancel: () => void;
  onSavingChange: (saving: boolean) => void;
};

export function CreateTemplateForm({ inline }: { inline?: InlineProductCreation } = {}) {
  const errorId = useId();
  const isHydrated = useSyncExternalStore(subscribeToHydration, getClientHydration, getServerHydration);
  const [nativeState, nativeAction, isNativePending] = useActionState(
    createProductModelTemplateAction,
    initialState
  );
  const [state, setState] = useState<ProductActionState | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [category, setCategory] = useState<ProductCategory>(() =>
    productCategories.find((option) => option === nativeState.values?.category) ?? inline?.category ?? "screen_protector"
  );
  const [lockedFields, setLockedFields] = useState<ReadonlySet<ReusableField>>(new Set());
  const [fieldValues, setFieldValues] = useState<Record<ReusableField, string>>(() => ({
    category,
    default_price: String(nativeState.values?.default_price ?? reusableDefaults.default_price),
    initial_stock: String(nativeState.values?.initial_stock ?? reusableDefaults.initial_stock),
    minimum_stock: String(nativeState.values?.minimum_stock ?? reusableDefaults.minimum_stock),
    replenishment_extra: String(nativeState.values?.replenishment_extra ?? reusableDefaults.replenishment_extra),
    unit_cost: String(nativeState.values?.unit_cost ?? reusableDefaults.unit_cost)
  }));
  const [nextRegistration, setNextRegistration] = useState(0);
  const submitting = useRef(false);
  const lockPanel = useRef<HTMLDetailsElement>(null);
  const lockSummary = useRef<HTMLElement>(null);
  const modelName = useRef<HTMLInputElement>(null);
  const isSaving = isPending || isNativePending;

  useEffect(() => {
    if (nextRegistration > 0) modelName.current?.focus();
  }, [nextRegistration]);

  function closeLockPanel() {
    if (lockPanel.current) lockPanel.current.open = false;
    lockSummary.current?.focus();
  }

  function updatePreview(event: FormEvent<HTMLFormElement>) {
    if (inline) return;
    const data = new FormData(event.currentTarget);
    setFieldValues({
      category: String(data.get("category") ?? reusableDefaults.category),
      default_price: String(data.get("default_price") ?? ""),
      initial_stock: String(data.get("initial_stock") ?? ""),
      minimum_stock: String(data.get("minimum_stock") ?? ""),
      replenishment_extra: String(data.get("replenishment_extra") ?? ""),
      unit_cost: String(data.get("unit_cost") ?? "")
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || isNativePending) return;

    const form = event.currentTarget;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const continueRegistration = submitter?.getAttribute("value") === "next";
    const data = new FormData(form);
    submitting.current = true;
    inline?.onSavingChange(true);
    setIsPending(true);
    setState(initialState);

    const unknownResult = "Não foi possível confirmar o cadastro. Confira a lista de produtos antes de tentar novamente.";
    try {
      const result = await createProductModelTemplateAction(initialState, data);
      if (result?.error || !result?.success) {
        setState(result?.error ? result : { error: unknownResult });
        return;
      }

      if (inline) {
        if (result.createdProduct?.id && result.createdProduct.is_active) {
          inline.onSelect(result.createdProduct, true);
        } else {
          setState({ error: unknownResult });
        }
        return;
      }

      form.reset();
      const nextValues = {
        ...reusableDefaults,
        category: continueRegistration ? reusableDefaults.category : category
      };
      if (continueRegistration) {
        for (const field of lockedFields) {
          nextValues[field] = String(data.get(field) ?? reusableDefaults[field]);
        }
        setNextRegistration((value) => value + 1);
      }

      for (const field of reusableFieldNames) {
        const input = form.elements.namedItem(field);
        if (input instanceof HTMLInputElement) input.value = nextValues[field];
      }
      if (modelName.current) modelName.current.value = "";
      const active = form.elements.namedItem("is_active");
      if (active instanceof HTMLInputElement) active.checked = true;

      setCategory(nextValues.category as ProductCategory);
      setFieldValues(nextValues);
      setState(result);
    } catch {
      setState({ error: unknownResult });
    } finally {
      submitting.current = false;
      inline?.onSavingChange(false);
      setIsPending(false);
    }
  }

  const message = state ?? nativeState;
  const errorProps = (field: string) => message.fieldError === field ? { "aria-invalid": true, "aria-describedby": errorId } : {};

  return (
    <article className={inline ? "min-w-0" : "grid min-w-0 gap-4 rounded-md border border-line bg-surface p-4 shadow-sm sm:p-5"}>
      {!inline && <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase text-accent">Novo produto</p>
          <h2 className="mt-1 text-lg font-semibold text-foreground">Produto cadastrado</h2>
        </div>

        <details
          className="min-w-0 max-w-full"
          hidden={!isHydrated}
          ref={lockPanel}
          onKeyDown={(event) => {
            if (event.key === "Escape" && lockPanel.current?.open) {
              event.preventDefault();
              closeLockPanel();
            }
          }}
        >
          <summary className={`${secondaryButtonClass} w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden`} ref={lockSummary}>
            <Lock className="size-4" aria-hidden="true" />
            Travar campos{lockedFields.size > 0 && ` (${lockedFields.size})`}
          </summary>
          <div className="mt-2 grid gap-2 rounded-md border border-line bg-surface p-3 sm:max-w-sm">
            <p className="text-sm text-muted">
              Os campos selecionados manterão seus valores após salvar o produto com “Salvar e cadastrar próximo”.
            </p>
            <fieldset disabled={isSaving} className="min-w-0">
              <legend className="sr-only">Campos a preservar</legend>
              {reusableFieldNames.map((field) => (
                <label key={field} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-body">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 focus-visible:ring-2 focus-visible:ring-focus"
                    checked={lockedFields.has(field)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setLockedFields((current) => {
                        const next = new Set(current);
                        if (checked) next.add(field);
                        else next.delete(field);
                        return next;
                      });
                    }}
                  />
                  <span className="min-w-0 break-words">
                    {reusableFields[field]}
                    <span className="block text-xs text-muted">
                      {field === "category"
                        ? productCategoryLabels[category]
                        : fieldValues[field] || "Em branco"}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            <p className="text-xs text-muted" role="status">
              {lockedFields.size} {lockedFields.size === 1 ? "campo travado" : "campos travados"}
            </p>
            <div className="flex flex-wrap gap-2">
              <button className={secondaryButtonClass} type="button" disabled={isSaving || lockedFields.size === 0} onClick={() => setLockedFields(new Set())}>
                Destravar todos
              </button>
              <button className={secondaryButtonClass} type="button" onClick={closeLockPanel}>Concluir</button>
            </div>
          </div>
        </details>
      </div>}

      <form action={nativeAction} onSubmit={submit} onChange={updatePreview} className="grid gap-4">
        <fieldset disabled={isSaving} className="grid min-w-0 gap-4 sm:grid-cols-2">
          <legend className="sr-only">Dados do novo produto</legend>
          <label className="grid min-w-0 gap-2 text-sm font-medium text-body">
            <span>Categoria<LockIndicator shown={lockedFields.has("category")} /></span>
            <CategorySelect onChange={setCategory} value={category} errorId={message.fieldError === "category" ? errorId : undefined} />
            <CategoryBasePriceText category={category} />
          </label>

          <label className="grid min-w-0 gap-2 text-sm font-medium text-body">
            <span>Valor do modelo (opcional)<LockIndicator shown={lockedFields.has("default_price")} /></span>
            <input
              className="h-12 min-w-0 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
              inputMode="decimal"
              defaultValue={String(nativeState.values?.default_price ?? "")}
              {...errorProps("default_price")}
              name="default_price"
              placeholder="25,00"
            />
          </label>

          <label className="grid min-w-0 gap-2 text-sm font-medium text-body sm:col-span-2">
            Nome/modelo
            <input
              className="h-12 min-w-0 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
              maxLength={120}
              defaultValue={String(nativeState.values?.model_name ?? inline?.name ?? "")}
              {...errorProps("model_name")}
              name="model_name"
              ref={modelName}
              required
            />
          </label>

          <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-body sm:col-span-2">
            <input
              className="size-4 rounded border-line-strong text-accent focus:ring-focus"
              defaultChecked={inline ? true : nativeState.values?.is_active !== false}
              disabled={Boolean(inline)}
              name={inline ? undefined : "is_active"}
              type="checkbox"
            />
            {inline ? "Ativo para uso na saída" : "Ativo"}
          </label>
          {inline && <input type="hidden" name="is_active" value="on" />}

          <StockFields category={category} lockedFields={lockedFields} values={nativeState.values} fieldError={message.fieldError} errorId={errorId} expand={Boolean(inline)} />
        </fieldset>
        <StateMessage state={message} id={errorId} />
        <div className="grid gap-2 sm:flex sm:flex-wrap">
          <button className={secondaryButtonClass} disabled={isSaving} type="submit" value="create">
            <Plus className="size-4" aria-hidden="true" />
            {inline ? "Criar e selecionar produto" : "Criar produto"}
          </button>
          {inline ? (
            <button className={secondaryButtonClass} type="button" disabled={isSaving} onClick={inline.onCancel}>Cancelar</button>
          ) : <button
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-teal-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
            disabled={!isHydrated || isSaving}
            type="submit"
            value="next"
          >
            Salvar e cadastrar próximo
          </button>}
          {inline && message.duplicateProduct?.is_active && (
            <button className={secondaryButtonClass} type="button" disabled={isSaving} onClick={() => {
              if (message.duplicateProduct) inline.onSelect(message.duplicateProduct, false);
            }}>Selecionar produto existente</button>
          )}
        </div>
        {isSaving && <p className="text-sm text-muted" role="status">Criando produto…</p>}
      </form>
    </article>
  );
}

function TemplateCard({ template }: { template: ProductModelTemplate }) {
  const [category, setCategory] = useState<ProductCategory>(template.category);
  const [saveState, saveAction, isSaving] = useActionState(
    updateProductModelTemplateAction.bind(null, template.id),
    initialState
  );
  const [disableState, disableAction, isDisabling] = useActionState(
    disableProductModelTemplateAction.bind(null, template.id),
    initialState
  );
  const [deleteState, deleteAction, isDeleting] = useActionState(
    deleteProductModelTemplateAction.bind(null, template.id),
    initialState
  );

  return (
    <article className="grid gap-4 rounded-md border border-line bg-surface p-4 shadow-sm sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <ProductCategoryBadge category={template.category} />
          <h3 className="mt-2 break-words text-lg font-semibold text-foreground">
            {template.model_name}
          </h3>
          <p className="mt-1 text-sm text-muted">
            Valor do modelo: <MoneyDisplay value={template.default_price} />
          </p>
          <CategoryBasePriceText category={template.category} />
        </div>
        <span
          className={
            template.is_active
              ? "inline-flex w-fit rounded-md border border-success-line bg-success-soft px-2 py-1 text-xs font-semibold text-success"
              : "inline-flex w-fit rounded-md border border-line bg-surface-muted px-2 py-1 text-xs font-semibold text-muted"
          }
        >
          {template.is_active ? "Ativo" : "Inativo"}
        </span>
      </div>

      <section className="grid min-w-0 gap-2 rounded-md border border-line p-3">
        <h4 className="text-sm font-semibold text-foreground">Fornecedores</h4>
        <Link href={`/saidas/modelos/${template.id}/fornecedores`} className="min-h-11 py-3 text-sm text-accent underline">Fornecedores deste produto</Link>
      </section>

      <form action={saveAction} className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-2 text-sm font-medium text-body">
          Categoria
          <CategorySelect onChange={setCategory} value={category} />
          <CategoryBasePriceText category={category} />
        </label>

        <label className="grid gap-2 text-sm font-medium text-body">
          Valor do modelo (opcional)
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            defaultValue={String(template.default_price ?? "").replace(".", ",")}
            inputMode="decimal"
            name="default_price"
          />
        </label>

        <label className="grid gap-2 text-sm font-medium text-body sm:col-span-2">
          Nome/modelo
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            defaultValue={template.model_name}
            maxLength={120}
            name="model_name"
            required
          />
        </label>

        <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-body sm:col-span-2">
          <input
            className="size-4 rounded border-line-strong text-accent focus:ring-focus"
            defaultChecked={template.is_active}
            name="is_active"
            type="checkbox"
          />
          Ativo
        </label>

        <div className="grid gap-3 sm:col-span-2">
          <StockFields template={template} />
          <StateMessage state={saveState} />
          <div className="flex flex-wrap gap-2">
            <button
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-teal-700 px-4 text-sm font-semibold text-white transition hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-focus disabled:cursor-not-allowed disabled:bg-disabled-bg sm:w-auto"
              disabled={isSaving}
              type="submit"
            >
              <Save className="size-4" aria-hidden="true" />
              {isSaving ? "Salvando..." : "Salvar"}
            </button>
          </div>
        </div>
      </form>

      <div className="flex flex-wrap gap-2">
        <form action={disableAction}>
          <button
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-4 text-sm font-semibold text-body transition hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-focus disabled:cursor-not-allowed disabled:bg-canvas disabled:text-disabled sm:w-auto"
            disabled={isDisabling || !template.is_active}
            type="submit"
          >
            <Archive className="size-4" aria-hidden="true" />
            {isDisabling ? "Desativando..." : "Desativar"}
          </button>
        </form>
        <form
          action={deleteAction}
          onSubmit={(event) => {
            if (!confirm("Excluir este modelo? Essa acao sera um soft delete.")) {
              event.preventDefault();
            }
          }}
        >
          <button
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md border border-danger-line bg-danger-soft px-4 text-sm font-semibold text-danger transition hover:bg-danger-muted focus:outline-none focus:ring-2 focus:ring-danger-focus disabled:cursor-not-allowed disabled:bg-canvas disabled:text-disabled sm:w-auto"
            disabled={isDeleting}
            type="submit"
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {isDeleting ? "Excluindo..." : "Excluir"}
          </button>
        </form>
      </div>
      <StateMessage state={disableState} />
      <StateMessage state={deleteState} />
    </article>
  );
}

export function ProductModelTemplateManager({
  templates
}: ProductModelTemplateManagerProps) {
  const [filter, setFilter] = useState<ProductCategory | "all">("all");
  const [search, setSearch] = useState("");
  const filteredTemplates = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();

    return templates.filter((template) => {
      const matchesCategory = filter === "all" || template.category === filter;
      const matchesSearch =
        !normalizedSearch ||
        template.model_name.toLowerCase().includes(normalizedSearch);

      return matchesCategory && matchesSearch;
    });
  }, [filter, search, templates]);

  return (
    <section className="grid gap-4">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold text-foreground">
            Produtos cadastrados
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted">
            Ative, desative e ajuste os produtos usados no formulario de saida.
          </p>
        </div>

        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:w-[29rem] xl:shrink-0">
          <label className="grid gap-2 text-sm font-medium text-body">
            Buscar por nome
            <span className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-disabled"
                aria-hidden="true"
              />
              <input
                className="h-11 w-full rounded-md border border-line-strong bg-surface pl-9 pr-3 text-sm text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft"
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Ex.: iPhone 11"
                value={search}
              />
            </span>
          </label>

          <label className="grid gap-2 text-sm font-medium text-body">
            Categoria
            <select
              className="h-11 rounded-md border border-line-strong bg-surface px-3 text-sm text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft"
              onChange={(event) =>
                setFilter(event.target.value as ProductCategory | "all")
              }
              value={filter}
            >
              <option value="all">Todas</option>
              {productCategories.map((category) => (
                <option key={category} value={category}>
                  {productCategoryLabels[category]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <CreateTemplateForm />

      {filteredTemplates.length === 0 ? (
        <div className="rounded-md border border-dashed border-line-strong bg-surface p-5 text-sm text-muted">
          Nenhum modelo encontrado.
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {filteredTemplates.map((template) => (
            <TemplateCard key={template.id} template={template} />
          ))}
        </div>
      )}
    </section>
  );
}
