"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getCurrentUser, requireAuth } from "@/lib/auth/queries";
import {
  getCurrentOrganization,
  requireOrganization,
  type CurrentOrganization
} from "@/lib/organization/queries";
import {
  currentMonthRange,
  productCategories,
  parsePhoneMoney,
  productCategoryLabels,
  type ProductCategory
} from "@/lib/products/format";
import { groupRestockOutflows } from "@/lib/products/restock";
import { createClient } from "@/lib/supabase/server";
import {
  createProductModelTemplateSchema,
  createProductOutflowSchema,
  deleteProductModelTemplateSchema,
  deleteProductOutflowSchema,
  outflowReportFilterSchema,
  updateProductModelTemplateSchema,
  updateProductOutflowSchema
} from "@/lib/validations/product.schema";

export type ProductActionState = {
  error?: string;
  success?: string;
  values?: Record<string, string | boolean>;
  fieldError?: string;
  createdProduct?: OutflowProduct;
  duplicateProduct?: OutflowProduct;
};

export type ProductModelTemplate = {
  id: string;
  organization_id: string;
  category: ProductCategory;
  model_name: string;
  default_price: number | string | null;
  stock_quantity: number;
  minimum_stock: number;
  replenishment_extra: number;
  phone_stock_controlled?: boolean;
  phone_replenishment_enabled?: boolean;
  unit_cost: number | string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string | null;
  deleted_at: string | null;
};

export type OutflowProduct = Pick<ProductModelTemplate,
  "id" | "category" | "model_name" | "default_price" | "stock_quantity" | "is_active" | "phone_stock_controlled"
>;

export type ProductOutflow = {
  inventory_tracked: boolean;
  acquisition_unit_cost?: number | string | null;
  id: string;
  organization_id: string;
  category: ProductCategory;
  model_template_id: string | null;
  custom_model_name: string | null;
  quantity: number;
  unit_price: number | string;
  total_price: number | string;
  sold_at: string;
  customer_id: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string | null;
  deleted_at: string | null;
  product_model_templates:
    | Pick<ProductModelTemplate, "id" | "model_name" | "phone_stock_controlled" | "phone_replenishment_enabled" | "is_active" | "deleted_at">
    | Array<Pick<ProductModelTemplate, "id" | "model_name" | "phone_stock_controlled" | "phone_replenishment_enabled" | "is_active" | "deleted_at">>
    | null;
  customers: LinkedOutflowCustomer | LinkedOutflowCustomer[] | null;
};

type LinkedOutflowCustomer = { id: string; name: string };

export type RestockReportRow = {
  category: ProductCategory;
  model: string;
  quantity: number;
  total: number;
};

export type RestockReport = {
  month: string;
  rows: RestockReportRow[];
  totalQuantity: number;
  totalSold: number;
  topCategory: ProductCategory | null;
};

const MODEL_TEMPLATE_SELECT =
  "id, organization_id, category, model_name, default_price, stock_quantity, minimum_stock, replenishment_extra, phone_stock_controlled, phone_replenishment_enabled, unit_cost, is_active, created_by, created_at, updated_at, deleted_at";

const OUTFLOW_PRODUCT_SELECT = "id, category, model_name, default_price, stock_quantity, is_active, phone_stock_controlled";
const PRODUCT_SEARCH_LIMIT = 20;
const productSearchSchema = z.string().trim().min(1).max(120);

function literalProductPattern(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}


function normalizeCategorySearch(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").replace(/\s+/g, " ");
}

const OUTFLOW_SELECT =
  "id, organization_id, category, model_template_id, custom_model_name, quantity, unit_price, total_price, sold_at, customer_id, notes, created_by, created_at, updated_at, deleted_at, inventory_tracked, acquisition_unit_cost, product_model_templates(id, model_name, phone_stock_controlled, phone_replenishment_enabled, is_active, deleted_at), customers(id, name)";

function singleRelation<T>(value: T | T[] | null | undefined) {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

function modelTemplateFormValues(formData: FormData) {
  return {
    category: String(formData.get("category") ?? ""),
    model_name: String(formData.get("model_name") ?? ""),
    default_price: String(formData.get("default_price") ?? ""),
    minimum_stock: String(formData.get("minimum_stock") ?? "0"),
    replenishment_extra: String(formData.get("replenishment_extra") ?? "0"),
    unit_cost: String(formData.get("unit_cost") ?? ""),
    initial_stock: String(formData.get("initial_stock") ?? "0"),
    is_active: formData.get("is_active") === "on",
    phone_stock_controlled: formData.get("phone_stock_controlled") === "on",
    phone_replenishment_enabled: formData.get("phone_replenishment_enabled") === "on"
  };
}

function outflowFormValues(formData: FormData) {
  return {
    request_id: String(formData.get("request_id") ?? ""),
    acquisition_unit_cost: String(formData.get("acquisition_unit_cost") ?? ""),
    category: String(formData.get("category") ?? ""),
    model_template_id: String(formData.get("model_template_id") ?? ""),
    custom_model_name: String(formData.get("custom_model_name") ?? ""),
    quantity: String(formData.get("quantity") ?? ""),
    unit_price: String(formData.get("unit_price") ?? ""),
    sold_at: String(formData.get("sold_at") ?? ""),
    customer_id: String(formData.get("customer_id") ?? ""),
    notes: String(formData.get("notes") ?? ""),
    save_as_template: formData.get("save_as_template") === "on"
  };
}

function getMonthBounds(month?: string) {
  const current = currentMonthRange();
  const safeMonth = month && /^\d{4}-\d{2}$/.test(month) ? month : current.month;
  const [yearText, monthText] = safeMonth.split("-");
  const year = Number(yearText);
  const monthNumber = Number(monthText);
  const start = `${safeMonth}-01`;
  const endDate = new Date(Date.UTC(year, monthNumber, 0));
  const end = `${safeMonth}-${String(endDate.getUTCDate()).padStart(2, "0")}`;

  return { start, end, month: safeMonth };
}

function friendlyModelError(code?: string) {
  if (code === "23505") {
    return "Ja existe um modelo ativo com esse nome nesta categoria.";
  }

  return "Nao foi possivel salvar o modelo. Tente novamente.";
}

async function getProductActionContext(): Promise<
  | {
      ok: true;
      userId: string;
      organization: CurrentOrganization;
    }
  | {
      ok: false;
      error: string;
    }
> {
  const user = await getCurrentUser();

  if (!user) {
    return {
      ok: false,
      error: "Sua sessao expirou. Entre novamente para continuar."
    };
  }

  const organization = await getCurrentOrganization();

  if (!organization) {
    return {
      ok: false,
      error: "Nenhuma organizacao ativa foi encontrada para este usuario."
    };
  }

  return { ok: true, userId: user.id, organization };
}

async function findActiveTemplateDuplicate({
  organizationId,
  category,
  modelName,
  ignoredId
}: {
  organizationId: string;
  category: ProductCategory;
  modelName: string;
  ignoredId?: string;
}) {
  const supabase = await createClient();
  let query = supabase
    .from("product_model_templates")
    .select(OUTFLOW_PRODUCT_SELECT)
    .eq("organization_id", organizationId)
    .eq("category", category)
    .eq("is_active", true)
    .is("deleted_at", null)
    .regexIMatch("model_name", `^${literalProductPattern(modelName)}$`)
    .limit(1);

  if (ignoredId) {
    query = query.neq("id", ignoredId);
  }

  const { data, error } = await query.maybeSingle<OutflowProduct>();

  if (error) {
    console.error("Erro ao verificar duplicidade de modelo:", error);
    return { error: "Nao foi possivel verificar se o modelo ja existe." };
  }

  return { template: data ?? null };
}

async function getTemplateForOrganization(
  organizationId: string,
  templateId: string
) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_model_templates")
    .select("id, category, model_name, default_price, is_active, deleted_at")
    .eq("id", templateId)
    .eq("organization_id", organizationId)
    .is("deleted_at", null)
    .maybeSingle<{
      id: string;
      category: ProductCategory;
      model_name: string;
      default_price: number | string | null;
      is_active: boolean;
      deleted_at: string | null;
    }>();

  if (error) {
    console.error("Erro ao buscar modelo salvo:", error);
  }

  return data ?? null;
}

async function ensureCustomerFromOrganization(
  organizationId: string,
  customerId?: string
) {
  if (!customerId) {
    return true;
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("customers")
    .select("id")
    .eq("id", customerId)
    .eq("organization_id", organizationId)
    .is("deleted_at", null)
    .maybeSingle<{ id: string }>();

  if (error) {
    console.error("Erro ao validar cliente da venda:", error);
  }

  return Boolean(data);
}

function revalidateInventory() {
  for (const path of ["/estoque", "/estoque/movimentacoes", "/estoque/reposicao"]) revalidatePath(path);
  revalidatePath("/estoque/[id]", "page");
}

function filterText(value: string) {
  return value.replace(/[,%]/g, " ").replace(/\s+/g, " ").trim();
}

export async function getProductModelTemplates(input?: {
  category?: string;
  includeInactive?: boolean;
}) {
  await requireAuth();
  const organization = await requireOrganization();
  const supabase = await createClient();
  let query = supabase
    .from("product_model_templates")
    .select(MODEL_TEMPLATE_SELECT)
    .eq("organization_id", organization.id)
    .is("deleted_at", null)
    .order("category", { ascending: true })
    .order("model_name", { ascending: true });

  if (!input?.includeInactive) {
    query = query.eq("is_active", true);
  }

  if (input?.category) {
    query = query.eq("category", input.category);
  }

  const { data, error } = await query.returns<ProductModelTemplate[]>();

  if (error) {
    console.error("Erro ao carregar modelos de produtos:", error);
    return [];
  }

  return data ?? [];
}

export async function getInitialOutflowProduct(templateId?: string) {
  const parsed = z.uuid().safeParse(templateId);
  if (!parsed.success) return null;

  const organization = await requireOrganization();
  const supabase = await createClient();
  const { data, error } = await supabase.from("product_model_templates")
    .select(OUTFLOW_PRODUCT_SELECT)
    .eq("organization_id", organization.id)
    .eq("id", parsed.data)
    .eq("is_active", true)
    .is("deleted_at", null)
    .maybeSingle<OutflowProduct>();
  if (error) console.error("Erro ao carregar produto inicial da saída:", error);
  return error ? null : data;
}

export async function searchOutflowProducts(term: string): Promise<
  { products: OutflowProduct[]; hasMore: boolean } | { error: string }
> {
  const parsed = productSearchSchema.safeParse(term);
  if (!parsed.success) return { error: "Digite de 1 a 120 caracteres para pesquisar." };

  const context = await getProductActionContext();
  if (!context.ok) return { error: context.error };

  const supabase = await createClient();
  const baseQuery = () => supabase.from("product_model_templates")
    .select(OUTFLOW_PRODUCT_SELECT)
    .eq("organization_id", context.organization.id)
    .eq("is_active", true)
    .is("deleted_at", null)
    .order("model_name")
    .order("id")
    .limit(PRODUCT_SEARCH_LIMIT + 1);

  const normalizedTerm = normalizeCategorySearch(parsed.data);
  const category = [...productCategories].sort((a, b) => productCategoryLabels[b].length - productCategoryLabels[a].length).find((value) => {
    const label = normalizeCategorySearch(productCategoryLabels[value]);
    return normalizedTerm === label || normalizedTerm.startsWith(label + " ");
  });
  const queries = [baseQuery().regexIMatch("model_name", literalProductPattern(parsed.data))];
  if (category) {
    const labelWords = productCategoryLabels[category].split(" ").length;
    const model = parsed.data.split(/\s+/).slice(labelWords).join(" ");
    const query = baseQuery().eq("category", category);
    queries.push(model ? query.regexIMatch("model_name", literalProductPattern(model)) : query);
  }

  const results = await Promise.all(queries.map((query) => query.returns<OutflowProduct[]>()));
  for (const { data, error } of results) {
    if (error || !Array.isArray(data)) {
      console.error("Erro ao pesquisar produtos da saída:", error);
      return { error: "Não foi possível concluir a pesquisa. Tente novamente." };
    }
  }

  const products = [...new Map(results.flatMap(({ data }) => (data ?? []).map((product) => [product.id, product] as const))).values()];
  return { products: products.slice(0, PRODUCT_SEARCH_LIMIT), hasMore: products.length > PRODUCT_SEARCH_LIMIT };
}

export async function createProductModelTemplateAction(
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const context = await getProductActionContext();
  const values = modelTemplateFormValues(formData);

  if (!context.ok) {
    return { error: context.error, values };
  }

  const parsed = createProductModelTemplateSchema.safeParse(values);

  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Revise os dados do modelo.",
      fieldError: String(parsed.error.issues[0]?.path[0] ?? ""),
      values
    };
  }

  if (parsed.data.category === "cell_phone" && !parsed.data.phone_stock_controlled
    && (parsed.data.phone_replenishment_enabled || parsed.data.initial_stock > 0)) {
    return { error: "Ative o controle de estoque antes de definir saldo ou participar da reposição.", values };
  }

  const duplicateLookup = {
    organizationId: context.organization.id,
    category: parsed.data.category,
    modelName: parsed.data.model_name
  };
  const duplicate = await findActiveTemplateDuplicate(duplicateLookup);

  if (duplicate.error) {
    return { error: duplicate.error, values };
  }

  if (duplicate.template) {
    return {
      error: friendlyModelError("23505"),
      fieldError: "model_name",
      duplicateProduct: duplicate.template,
      values
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.from("product_model_templates").insert({
    organization_id: context.organization.id,
    category: parsed.data.category,
    model_name: parsed.data.model_name,
    default_price: parsed.data.default_price ?? null,
    stock_quantity: parsed.data.initial_stock,
    minimum_stock: parsed.data.minimum_stock,
    replenishment_extra: parsed.data.replenishment_extra,
      ...(parsed.data.category === "cell_phone" ? {
        phone_stock_controlled: parsed.data.phone_stock_controlled,
        phone_replenishment_enabled: parsed.data.phone_replenishment_enabled
      } : {}),
    unit_cost: parsed.data.unit_cost ?? null,
    is_active: parsed.data.is_active,
    created_by: context.userId
  }).select(OUTFLOW_PRODUCT_SELECT).single<OutflowProduct>();

  if (error) {
    console.error("Erro ao criar modelo de produto:", error);
    const conflict = error.code === "23505" ? await findActiveTemplateDuplicate(duplicateLookup) : undefined;
    return {
      error: friendlyModelError(error.code),
      fieldError: error.code === "23505" ? "model_name" : undefined,
      duplicateProduct: conflict?.template ?? undefined,
      values
    };
  }

  if (!data?.id) return { error: "Não foi possível confirmar o cadastro. Confira os produtos antes de tentar novamente.", values };

  revalidateInventory();
  revalidatePath("/saidas");
  revalidatePath("/saidas/nova");
  revalidatePath("/saidas/modelos");

  return { success: "Modelo criado.", createdProduct: data };
}

export async function updateProductModelTemplateAction(
  templateId: string,
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const context = await getProductActionContext();
  const values = modelTemplateFormValues(formData);

  if (!context.ok) {
    return { error: context.error, values };
  }

  const parsed = updateProductModelTemplateSchema.safeParse({
    id: templateId,
    ...values
  });

  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Revise os dados do modelo.",
      values
    };
  }

  if (parsed.data.is_active) {
    if (parsed.data.category === "cell_phone" && !parsed.data.phone_stock_controlled && parsed.data.phone_replenishment_enabled) {
    return { error: "Ative o controle de estoque antes de participar da reposição.", values };
  }

  const duplicate = await findActiveTemplateDuplicate({
      organizationId: context.organization.id,
      category: parsed.data.category,
      modelName: parsed.data.model_name,
      ignoredId: parsed.data.id
    });

    if (duplicate.error) {
      return { error: duplicate.error, values };
    }

    if (duplicate.template) {
      return {
        error: "Ja existe um modelo ativo com esse nome nesta categoria.",
        values
      };
    }
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_model_templates")
    .update({
      category: parsed.data.category,
      model_name: parsed.data.model_name,
      default_price: parsed.data.default_price ?? null,
      minimum_stock: parsed.data.minimum_stock,
      replenishment_extra: parsed.data.replenishment_extra,
      ...(parsed.data.category === "cell_phone" ? {
        phone_stock_controlled: parsed.data.phone_stock_controlled,
        phone_replenishment_enabled: parsed.data.phone_replenishment_enabled
      } : {}),
      unit_cost: parsed.data.unit_cost ?? null,
      is_active: parsed.data.is_active
    })
    .eq("id", parsed.data.id)
    .eq("organization_id", context.organization.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error || !data) {
    console.error("Erro ao atualizar modelo de produto:", error);
    return { error: friendlyModelError(error?.code), values };
  }

  revalidateInventory();
  revalidatePath("/saidas");
  revalidatePath("/saidas/nova");
  revalidatePath("/saidas/modelos");
  revalidatePath("/relatorios/reposicao");

  return { success: "Modelo atualizado." };
}

export async function disableProductModelTemplateAction(
  templateId: string,
  prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  void prevState;
  void formData;

  const context = await getProductActionContext();

  if (!context.ok) {
    return { error: context.error };
  }

  const parsed = deleteProductModelTemplateSchema.safeParse({ id: templateId });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Modelo invalido." };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_model_templates")
    .update({ is_active: false })
    .eq("id", parsed.data.id)
    .eq("organization_id", context.organization.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error || !data) {
    console.error("Erro ao desativar modelo de produto:", error);
    return { error: "Nao foi possivel desativar o modelo." };
  }

  revalidateInventory();
  revalidatePath("/saidas/nova");
  revalidatePath("/saidas/modelos");

  return { success: "Modelo desativado." };
}

export async function deleteProductModelTemplateAction(
  templateId: string,
  prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  void prevState;
  void formData;

  const context = await getProductActionContext();

  if (!context.ok) {
    return { error: context.error };
  }

  const parsed = deleteProductModelTemplateSchema.safeParse({ id: templateId });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Modelo invalido." };
  }

  const now = new Date().toISOString();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_model_templates")
    .update({ is_active: false, deleted_at: now })
    .eq("id", parsed.data.id)
    .eq("organization_id", context.organization.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error || !data) {
    console.error("Erro ao excluir modelo de produto:", error);
    return { error: "Nao foi possivel excluir o modelo." };
  }

  revalidateInventory();
  revalidatePath("/saidas/nova");
  revalidatePath("/saidas/modelos");

  return { success: "Modelo excluido." };
}

export async function getProductOutflows(input?: {
  category?: string;
  q?: string;
  month?: string;
  start?: string;
  end?: string;
}) {
  await requireAuth();
  const organization = await requireOrganization();
  const parsed = outflowReportFilterSchema.safeParse(input ?? {});
  const monthBounds = getMonthBounds(input?.month);

  if (!parsed.success) {
    return {
      outflows: [] as ProductOutflow[],
      filters: {
        category: "",
        q: "",
        start: monthBounds.start,
        end: monthBounds.end,
        month: monthBounds.month
      },
      error: parsed.error.issues[0]?.message ?? "Filtros invalidos."
    };
  }

  const start = parsed.data.start ?? monthBounds.start;
  const end = parsed.data.end ?? monthBounds.end;
  const supabase = await createClient();
  let query = supabase
    .from("product_outflows")
    .select(OUTFLOW_SELECT)
    .eq("organization_id", organization.id)
    .is("deleted_at", null)
    .gte("sold_at", start)
    .lte("sold_at", end)
    .order("sold_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(500);

  if (parsed.data.category) {
    query = query.eq("category", parsed.data.category);
  }

  const { data, error } = await query.returns<ProductOutflow[]>();

  if (error) {
    console.error("Erro ao carregar saidas de produtos:", error);
    return {
      outflows: [] as ProductOutflow[],
      filters: {
        category: parsed.data.category ?? "",
        q: parsed.data.q ?? "",
        start,
        end,
        month: monthBounds.month
      },
      error: "Nao foi possivel carregar as saidas."
    };
  }

  const q = parsed.data.q ? filterText(parsed.data.q).toLowerCase() : "";
  const outflows = q
    ? (data ?? []).filter((outflow) => {
        const template = singleRelation(outflow.product_model_templates);
        const model = template?.model_name ?? outflow.custom_model_name ?? "";

        return model.toLowerCase().includes(q);
      })
    : data ?? [];

  return {
    outflows,
    filters: {
      category: parsed.data.category ?? "",
      q: parsed.data.q ?? "",
      start,
      end,
      month: monthBounds.month
    },
    error: undefined
  };
}

export async function createProductOutflowAction(
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const context = await getProductActionContext();
  const values = outflowFormValues(formData);

  if (!context.ok) {
    return { error: context.error, values };
  }

  const parsed = createProductOutflowSchema.safeParse({ ...values, unit_price: values.category === "cell_phone" ? Number(parsePhoneMoney(values.unit_price) ?? NaN) : values.unit_price });

  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Revise os dados da saida.",
      values
    };
  }

  const customerOk = await ensureCustomerFromOrganization(
    context.organization.id,
    parsed.data.customer_id
  );

  if (!customerOk) {
    return { error: "Cliente nao encontrado nesta organizacao.", values };
  }

  let category = parsed.data.category;
  const modelTemplateId = parsed.data.model_template_id ?? null;
  let customModelName = parsed.data.custom_model_name ?? null;

  if (modelTemplateId) {
    const template = await getTemplateForOrganization(
      context.organization.id,
      modelTemplateId
    );

    if (!template || !template.is_active) {
      return {
        error: "Modelo salvo nao encontrado ou inativo nesta organizacao.",
        values
      };
    }

    category = template.category;
    customModelName = null;
  }

  const phoneSale = category === "cell_phone";
  const phonePrice = phoneSale ? parsePhoneMoney(values.unit_price) : null;
  const acquisitionCost = phoneSale ? parsePhoneMoney(values.acquisition_unit_cost) : null;
  if (phoneSale && (parsed.data.quantity !== 1 || !phonePrice || (values.acquisition_unit_cost.trim() && !acquisitionCost))) {
    return { error: "Informe preço e custo válidos, com até duas casas decimais, e registre um celular por venda.", values };
  }
  const totalPrice = parsed.data.quantity * parsed.data.unit_price;
  const supabase = await createClient();
  if (phoneSale && !z.string().uuid().safeParse(values.request_id).success) {
    return { error: "Reabra o formulário para iniciar a venda.", values };
  }
  const { error } = phoneSale ? await supabase.rpc("register_phone_sale", {
    p_organization_id: context.organization.id, p_request_id: values.request_id,
    p_model_id: modelTemplateId, p_model_name: customModelName, p_unit_price: phonePrice,
    p_acquisition_cost: acquisitionCost, p_sold_at: parsed.data.sold_at,
    p_customer_id: parsed.data.customer_id ?? null, p_notes: parsed.data.notes ?? null
  }) : await supabase.from("product_outflows").insert({
    organization_id: context.organization.id,
    category,
    model_template_id: modelTemplateId,
    custom_model_name: customModelName,
    quantity: parsed.data.quantity,
    unit_price: parsed.data.unit_price,
    total_price: totalPrice,
    sold_at: parsed.data.sold_at,
    customer_id: parsed.data.customer_id ?? null,
    notes: parsed.data.notes ?? null,
    created_by: context.userId
  });

  if (error) {
    console.error("Erro ao criar saida de produto:", error);
    return {
      error: phoneSale && error.code === "23514" ? "Estoque insuficiente para este celular."
        : phoneSale && error.code === "22023" ? error.message : "Nao foi possivel registrar a saida. Tente novamente.",
      values
    };
  }

  revalidateInventory();
  revalidatePath("/saidas");
  revalidatePath("/saidas/nova");
  revalidatePath("/saidas/modelos");
  revalidatePath("/relatorios/reposicao");
  revalidatePath("/dashboard");
  redirect("/saidas");
}

export async function updateProductOutflowAction(
  outflowId: string,
  _prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  const context = await getProductActionContext();
  const values = outflowFormValues(formData);

  if (!context.ok) {
    return { error: context.error, values };
  }

  const parsed = updateProductOutflowSchema.safeParse({
    id: outflowId,
    ...values,
    unit_price: values.category === "cell_phone" ? Number(parsePhoneMoney(values.unit_price) ?? NaN) : values.unit_price
  });

  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? "Revise os dados da saida.",
      values
    };
  }

  const customerOk = await ensureCustomerFromOrganization(
    context.organization.id,
    parsed.data.customer_id
  );

  if (!customerOk) {
    return { error: "Cliente nao encontrado nesta organizacao.", values };
  }

  let category = parsed.data.category;
  const modelTemplateId = parsed.data.model_template_id ?? null;
  let customModelName = parsed.data.custom_model_name ?? null;

  if (modelTemplateId) {
    const template = await getTemplateForOrganization(
      context.organization.id,
      modelTemplateId
    );

    if (!template) {
      return { error: "Modelo salvo nao encontrado nesta organizacao.", values };
    }

    category = template.category;
    customModelName = null;
  }

  const phoneSale = category === "cell_phone";
  const phonePrice = phoneSale ? parsePhoneMoney(values.unit_price) : null;
  const acquisitionCost = phoneSale ? parsePhoneMoney(values.acquisition_unit_cost) : null;
  if (phoneSale && (parsed.data.quantity !== 1 || !phonePrice || (values.acquisition_unit_cost.trim() && !acquisitionCost))) {
    return { error: "Informe preço e custo válidos, com até duas casas decimais, e registre um celular por venda.", values };
  }
  const totalPrice = parsed.data.quantity * parsed.data.unit_price;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_outflows")
    .update({
      category,
      model_template_id: modelTemplateId,
      custom_model_name: customModelName,
      quantity: parsed.data.quantity,
      unit_price: phonePrice ?? parsed.data.unit_price,
      ...(phoneSale ? { acquisition_unit_cost: acquisitionCost } : {}),
      total_price: totalPrice,
      sold_at: parsed.data.sold_at,
      customer_id: parsed.data.customer_id ?? null,
      notes: parsed.data.notes ?? null
    })
    .eq("id", parsed.data.id)
    .eq("organization_id", context.organization.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error || !data) {
    console.error("Erro ao atualizar saida de produto:", error);
    return { error: "Nao foi possivel atualizar a saida.", values };
  }

  revalidateInventory();
  revalidatePath("/saidas");
  revalidatePath("/relatorios/reposicao");
  revalidatePath("/dashboard");

  return { success: "Saida atualizada." };
}

export async function deleteProductOutflowAction(
  outflowId: string,
  prevState: ProductActionState,
  formData: FormData
): Promise<ProductActionState> {
  void prevState;
  void formData;

  const context = await getProductActionContext();

  if (!context.ok) {
    return { error: context.error };
  }

  const parsed = deleteProductOutflowSchema.safeParse({ id: outflowId });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Saida invalida." };
  }

  const now = new Date().toISOString();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("product_outflows")
    .update({ deleted_at: now })
    .eq("id", parsed.data.id)
    .eq("organization_id", context.organization.id)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (error || !data) {
    console.error("Erro ao excluir saida de produto:", error);
    return { error: "Nao foi possivel excluir a saida." };
  }

  revalidateInventory();
  revalidatePath("/saidas");
  revalidatePath("/relatorios/reposicao");
  revalidatePath("/dashboard");

  return { success: "Saida excluida." };
}

export async function getMonthlyRestockReport(input?: {
  month?: string;
  category?: string;
}) {
  await requireAuth();
  const organization = await requireOrganization();
  const parsed = outflowReportFilterSchema.safeParse(input ?? {});
  const bounds = getMonthBounds(input?.month);

  if (!parsed.success) {
    return {
      report: {
        month: bounds.month,
        rows: [] as RestockReportRow[],
        totalQuantity: 0,
        totalSold: 0,
        topCategory: null
      } satisfies RestockReport,
      error: parsed.error.issues[0]?.message ?? "Filtros invalidos."
    };
  }

  const supabase = await createClient();
  const pageSize = 500;
  const data: ProductOutflow[] = [];
  let error = null;
  for (let offset = 0; ; offset += pageSize) {
    let query = supabase.from("product_outflows").select(OUTFLOW_SELECT)
      .eq("organization_id", organization.id).is("deleted_at", null)
      .gte("sold_at", bounds.start).lte("sold_at", bounds.end)
      .order("id").range(offset, offset + pageSize - 1);
    if (parsed.data.category) query = query.eq("category", parsed.data.category);
    const page = await query.returns<ProductOutflow[]>();
    if (page.error) {
      error = page.error;
      break;
    }
    data.push(...(page.data ?? []));
    if ((page.data?.length ?? 0) < pageSize) break;
  }

  if (error) {
    console.error("Erro ao gerar relatorio de reposicao:", error);
    return {
      report: {
        month: bounds.month,
        rows: [] as RestockReportRow[],
        totalQuantity: 0,
        totalSold: 0,
        topCategory: null
      } satisfies RestockReport,
      error: "Nao foi possivel gerar o relatorio."
    };
  }

  const rows = groupRestockOutflows(data.filter(outflow => {
    if (outflow.category !== "cell_phone") return true;
    const model = singleRelation(outflow.product_model_templates);
    return outflow.inventory_tracked && model?.phone_stock_controlled && model.phone_replenishment_enabled
      && model.is_active && !model.deleted_at;
  })).map(
    ({ category, model, quantity, total }) =>
      ({
        category,
        model,
        quantity,
        total
      }) satisfies RestockReportRow
  );
  const categoryTotals = new Map<ProductCategory, number>();

  for (const row of rows) {
    categoryTotals.set(
      row.category,
      (categoryTotals.get(row.category) ?? 0) + row.quantity
    );
  }

  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  const totalSold = rows.reduce((sum, row) => sum + row.total, 0);
  const topCategory =
    Array.from(categoryTotals.entries()).sort((left, right) => right[1] - left[1])[0]?.[0] ??
    null;

  return {
    report: {
      month: bounds.month,
      rows,
      totalQuantity,
      totalSold,
      topCategory
    } satisfies RestockReport,
    error: undefined
  };
}

export async function getSalesSummaryByPeriod(input?: {
  month?: string;
  category?: string;
}) {
  const { report } = await getMonthlyRestockReport(input);

  return {
    totalQuantity: report.totalQuantity,
    totalSold: report.totalSold,
    topCategory: report.topCategory,
    restockItems: report.rows.length
  };
}

export async function getProductOutflowById(id: string) {
  await requireAuth();
  const organization = await requireOrganization();
  const supabase = await createClient();
  const { data, error } = await supabase.from("product_outflows").select(OUTFLOW_SELECT)
    .eq("id", id).eq("organization_id", organization.id).is("deleted_at", null).maybeSingle<ProductOutflow>();
  if (error) throw new Error("Não foi possível carregar a venda para edição.");
  return data;
}
