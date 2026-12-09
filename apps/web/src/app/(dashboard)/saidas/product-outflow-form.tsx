"use client";

import { formatMaintenanceCents, moneyCents } from "@/lib/maintenance/maintenance-cost";
import Link from "next/link";
import type { CustomerPickerOption } from "../clientes/actions";
import { CustomerPicker } from "@/components/customer-picker";
import { PackagePlus, Save } from "lucide-react";
import { useActionState, useRef, useState } from "react";
import {
  getSuggestedUnitPrice,
  formatCurrencyBRL,
  parseCurrencyInput,
  parsePhoneMoney,
  productCategories,
  productCategoryLabels,
  type ProductCategory
} from "@/lib/products/format";
import {
  createProductOutflowAction,
  updateProductOutflowAction,
  type ProductOutflow,
  type OutflowProduct,
  type ProductActionState,
  type ProductModelTemplate
} from "./actions";
import { OutflowProductDrawer, OutflowProductPicker } from "./outflow-product-picker";

type ProductOutflowFormProps = {
  templates?: ProductModelTemplate[];
  today: string;
  requestId?: string;
  outflow?: ProductOutflow;
  customer?: CustomerPickerOption | null;
  initialTemplate?: OutflowProduct | null;
};

const initialState: ProductActionState = {};

export function ProductOutflowForm({
  templates = [],
  today,
  requestId,
  outflow,
  customer,
  initialTemplate
}: ProductOutflowFormProps) {
  const [state, action, isPending] = useActionState(
    outflow ? updateProductOutflowAction.bind(null, outflow.id) : createProductOutflowAction,
    initialState
  );
  const [saleRequestId] = useState(requestId);
  const [category, setCategory] = useState<ProductCategory>(
    (state.values?.category as ProductCategory) || outflow?.category || initialTemplate?.category || "screen_protector"
  );
  const [selectedTemplate, setSelectedTemplate] = useState<OutflowProduct | null>(() =>
    outflow
      ? templates.find((item) => item.id === (state.values?.model_template_id ?? outflow.model_template_id)) ?? null
      : initialTemplate ?? null
  );
  const templateId = selectedTemplate?.id ?? "";
  const [unitPrice, setUnitPrice] = useState(
    String(state.values?.unit_price ?? outflow?.unit_price ?? getSuggestedUnitPrice(category, selectedTemplate)).replace(".", ",")
  );
  const [customModelName, setCustomModelName] = useState(
    String(state.values?.custom_model_name ?? outflow?.custom_model_name ?? "")
  );
  const [acquisitionCost, setAcquisitionCost] = useState(String(state.values?.acquisition_unit_cost ?? outflow?.acquisition_unit_cost ?? "").replace(".", ","));
  const [quantity, setQuantity] = useState(String(outflow?.quantity ?? 1));
  const [query, setQuery] = useState("");
  const [drawerName, setDrawerName] = useState<string | null>(null);
  const [selectionMessage, setSelectionMessage] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const editedUnitPrice = useRef(false);
  const phoneSale = category === "cell_phone";
  const fixedPhone = outflow?.category === "cell_phone";
  const trackedPhone = outflow?.inventory_tracked ?? selectedTemplate?.phone_stock_controlled ?? false;
  const phonePrice = moneyCents(parsePhoneMoney(unitPrice));
  const phoneCost = moneyCents(parsePhoneMoney(acquisitionCost));
  const gross = phonePrice === null || phoneCost === null ? null : phonePrice - phoneCost;
  const total = Number(quantity) * (parseCurrencyInput(unitPrice) ?? 0);
  const previewQuantity = selectedTemplate && (phoneSale ? trackedPhone : !outflow || outflow.inventory_tracked) ? selectedTemplate.stock_quantity
    + (outflow?.model_template_id === templateId ? outflow.quantity : 0) - (phoneSale ? 1 : Number(quantity)) : null;
  const activeTemplates = templates.filter((template) => template.is_active || template.id === outflow?.model_template_id);

  function applySuggestedPrice(value: ProductCategory, product?: OutflowProduct | null) {
    // A edição mantém o comportamento anterior. Na criação, respeite o preço digitado.
    if (outflow || !editedUnitPrice.current) {
      setUnitPrice(String(getSuggestedUnitPrice(value, product)).replace(".", ","));
    }
  }

  function handleCategoryChange(value: ProductCategory) {
    setCategory(value);
    setSelectedTemplate(null);
    setSelectionMessage("");
    applySuggestedPrice(value);
  }

  function selectProduct(product: OutflowProduct | null) {
    setSelectedTemplate(product);
    setSelectionMessage("");
    setQuery("");
    if (product) {
      setCategory(product.category);
      setCustomModelName("");
    }
    applySuggestedPrice(product?.category ?? category, product);
    searchInput.current?.focus();
  }

  const outflowForm = (
    <form action={action} className="grid w-full max-w-3xl gap-5">
      <div className="grid gap-4 rounded-md border border-line bg-surface p-4 shadow-sm sm:grid-cols-2 sm:p-5">
        {(!outflow || fixedPhone) && <input type="hidden" name="model_template_id" value={fixedPhone ? outflow.model_template_id ?? "" : templateId} />}
        {!outflow && <input type="hidden" name="request_id" value={String(state.values?.request_id ?? saleRequestId ?? "")} />}
        {fixedPhone && <input type="hidden" name="category" value="cell_phone" />}

        <label className="grid gap-2 text-sm font-medium text-body">
          Categoria/produto base
          <select
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            name="category"
            disabled={fixedPhone}
            onChange={(event) =>
              handleCategoryChange(event.target.value as ProductCategory)
            }
            value={category}
          >
            {productCategories.filter(item => !outflow || fixedPhone || item !== "cell_phone").map((item) => (
              <option key={item} value={item}>
                {productCategoryLabels[item]}
              </option>
            ))}
          </select>
        </label>

        {outflow && !fixedPhone ? <label className="grid gap-2 text-sm font-medium text-body">
          Usar produto na saida
          <select
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            name="model_template_id"
            onChange={(event) => selectProduct(activeTemplates.find((item) => item.id === event.target.value) ?? null)}
            value={templateId}
          >
            <option value="">Sem produto cadastrado</option>
            {activeTemplates.filter(template => template.category !== "cell_phone").map((template) => (
              <option key={template.id} value={template.id}>
                {productCategoryLabels[template.category]} - {template.model_name}
              </option>
            ))}
          </select>
        </label> : null}

        <label className="grid gap-2 text-sm font-medium text-body sm:col-span-2">
          Modelo digitado
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            disabled={Boolean(templateId || (fixedPhone && outflow.model_template_id))}
            maxLength={120}
            name="custom_model_name"
            readOnly={fixedPhone}
            onChange={(event) => setCustomModelName(event.target.value)}
            placeholder="Ex.: iPhone 11, Turbo USB-C, Motorola Edge 40 Neo"
            value={customModelName}
          />
        </label>

        <label className="grid gap-2 text-sm font-medium text-body">
          Quantidade
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            value={phoneSale ? "1" : quantity}
            readOnly={phoneSale}
            onChange={(event) => setQuantity(event.target.value)}
            min={1}
            name="quantity"
            required
            type="number"
            step={1}
          />
        </label>

        <label className="grid gap-2 text-sm font-medium text-body">
          Valor unitario
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            inputMode="decimal"
            name="unit_price"
            onChange={(event) => {
              editedUnitPrice.current = true;
              setUnitPrice(event.target.value);
            }}
            placeholder="25,00"
            required
            value={unitPrice}
          />
        </label>

        <label className="grid gap-2 text-sm font-medium text-body">
          Data da venda/saida
          <input
            className="h-12 rounded-md border border-line-strong bg-surface px-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            defaultValue={String(state.values?.sold_at ?? outflow?.sold_at ?? today)}
            name="sold_at"
            required
            type="date"
          />
        </label>

        {phoneSale && <label className="grid gap-2 text-sm font-medium text-body">
          Custo de aquisição (R$)
          <input name="acquisition_unit_cost" inputMode="decimal" value={acquisitionCost}
            onChange={event => setAcquisitionCost(event.target.value)}
            className="h-12 min-w-0 rounded-md border border-line-strong bg-surface px-3 focus-visible:ring-2 focus-visible:ring-focus" />
          <span className="text-xs text-muted">Deixe em branco se o custo deste aparelho ainda for desconhecido.</span>
        </label>}

        <CustomerPicker initialCustomer={customer ?? (outflow?.customer_id ? {
          id: outflow.customer_id, name: "Cliente indisponível", phone: null
        } : null)} />

        <label className="grid gap-2 text-sm font-medium text-body sm:col-span-2">
          Observacao
          <textarea
            className="min-h-28 rounded-md border border-line-strong bg-surface px-3 py-3 text-base text-foreground outline-none transition focus:border-accent-border focus:ring-2 focus:ring-focus-soft sm:text-sm"
            defaultValue={String(state.values?.notes ?? outflow?.notes ?? "")}
            maxLength={1000}
            name="notes"
          />
        </label>

        {!templateId && <p className="rounded-md border border-warning-line bg-warning-soft p-4 text-sm text-warning-strong sm:col-span-2">Modelos digitados serão vinculados ao catálogo de produtos para controlar o estoque. Um novo produto começa com saldo zero; esta saída poderá deixá-lo negativo.</p>}
      </div>

      {selectedTemplate && previewQuantity !== null && <p aria-live="polite" className="text-sm text-body">Estoque atual: {selectedTemplate.stock_quantity} un. · Saldo previsto: {previewQuantity} un. O saldo final será calculado pelo banco.</p>}
      {outflow && !outflow.inventory_tracked && <p className="rounded-md bg-warning-soft p-4 text-sm text-warning-strong">Saída histórica anterior ao controle de estoque. Editar ou cancelar este registro não altera o saldo atual.</p>}
      {phoneSale && <p className="text-sm text-body">{trackedPhone ? "Venda com baixa de estoque." : "Venda sem controle de estoque."} {gross !== null && `Resultado bruto: ${formatMaintenanceCents(gross)}.`}</p>}
      {phoneSale && previewQuantity !== null && previewQuantity < 0 && <p role="alert" className="text-sm text-danger">Estoque insuficiente para este celular.</p>}
      {!phoneSale && previewQuantity !== null && previewQuantity < 0 && <p role="alert" className="rounded-md border border-danger-line bg-danger-soft p-4 text-sm text-danger">ESTOQUE NEGATIVO: a saída será permitida, mas deixará uma divergência. Confira o estoque inicial ou faça um ajuste de contagem.</p>}
      <p className="rounded-md bg-accent-soft p-4 text-lg font-semibold" aria-live="polite">Total: {phoneSale ? (phonePrice === null ? "Revise o preço" : formatMaintenanceCents(phonePrice)) : Number.isFinite(total) ? formatCurrencyBRL(total) : "Revise quantidade e valor"}</p>
      {state.success ? <p role="status" className="rounded-md bg-accent-soft p-3">{state.success}</p> : null}
      {state.error ? (
        <p role="alert" className="rounded-md border border-danger-line bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div className="grid gap-3 sm:flex sm:flex-wrap">
        <button
          className="inline-flex h-12 items-center justify-center gap-2 rounded-md bg-teal-700 px-5 text-sm font-semibold text-white transition hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-focus disabled:cursor-not-allowed disabled:bg-disabled-bg"
          disabled={isPending}
          type="submit"
        >
          <Save className="size-4" aria-hidden="true" />
          {isPending ? "Salvando..." : outflow ? "Salvar alterações" : "Registrar saida"}
        </button>
        <Link
          className="inline-flex h-12 items-center justify-center rounded-md border border-line-strong bg-surface px-5 text-sm font-semibold text-body transition hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
          href="/saidas"
        >
          Cancelar
        </Link>
        <Link
          className="inline-flex h-12 items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-5 text-sm font-semibold text-body transition hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-focus"
          href="/saidas/modelos"
        >
          <PackagePlus className="size-4" aria-hidden="true" />
          Produtos cadastrados
        </Link>
      </div>
    </form>
  );

  return (
    <div className="grid w-full max-w-3xl gap-5">
      {!outflow && (
        <div className="grid min-w-0 gap-2 rounded-md border border-line bg-surface p-4 shadow-sm sm:p-5">
          <OutflowProductPicker
            query={query}
            onQueryChange={setQuery}
            selected={selectedTemplate}
            onSelect={selectProduct}
            onClear={() => selectProduct(null)}
            onCreate={setDrawerName}
            searchInput={searchInput}
            disabled={isPending}
          />
          {selectionMessage && <p role="status" className="text-sm text-success">{selectionMessage}</p>}
        </div>
      )}
      {outflowForm}
      {drawerName !== null && <OutflowProductDrawer
        name={drawerName}
        category={category}
        onClose={() => setDrawerName(null)}
        onSelect={(product, created) => {
          setDrawerName(null);
          selectProduct(product);
          setSelectionMessage(created ? "Produto cadastrado e selecionado." : "Produto existente selecionado.");
        }}
      />}
    </div>
  );
}
