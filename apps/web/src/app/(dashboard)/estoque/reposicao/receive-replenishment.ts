"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/queries";
import { requireOrganization } from "@/lib/organization/queries";
import { productCategories } from "@/lib/products/format";
import { createClient } from "@/lib/supabase/server";
import { REPLENISHMENT_BATCH_LIMIT } from "@/lib/products/replenishment-receipt";

const integer = z.number().int().min(-2147483648).max(2147483647);
const inputSchema = z.object({
  operationId: z.uuid(),
  owner: z.string().max(73),
  scope: z.object({
    category: z.enum(productCategories).or(z.literal("")),
    supplierId: z.uuid().or(z.literal("")),
    withoutSupplier: z.boolean(),
    search: z.string().max(120)
  }),
  items: z.array(z.object({
    id: z.uuid(), quantity: integer.min(1), stock: integer, minimum: integer.min(0),
    extra: integer.min(0), category: z.enum(productCategories), updated_at: z.string().max(64).nullable()
  })).min(1).max(REPLENISHMENT_BATCH_LIMIT)
});

export async function receiveReplenishment(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { error: "Confira a seleção e as quantidades do recebimento." };
  const [user, organization] = await Promise.all([requireAuth(), requireOrganization()]);
  if (parsed.data.owner !== `${organization.id}:${user.id}`) return { retry: true, error: "Retome o lote na mesma conta e organização." };
  const { operationId, scope, items } = parsed.data;
  const client = await createClient();
  const { data, error } = await client.rpc("receive_inventory_replenishment", {
    p_organization_id: organization.id, p_operation_id: operationId,
    p_category: scope.category || null, p_supplier_id: scope.supplierId || null,
    p_without_supplier: scope.withoutSupplier, p_search: scope.search.trim(), p_items: items
  });
  if (error) {
    if (error.code === "40001" || error.code === "55P03" || error.code === "40P01") {
      return { conflict: true, error: "O estoque ou os fornecedores mudaram durante a revisão. Atualize os dados e revise o lote." };
    }
    if (error.code === "42501") return { retry: true, error: "Retome o recebimento quando o acesso à organização for restabelecido." };
    if (error.code === "22023") return { error: "O recebimento não foi autorizado ou contém dados inválidos." };
    console.error("Erro no recebimento de reposição:", error.code);
    return { retry: true, error: "Não foi possível confirmar o resultado. Reenvie o mesmo lote para verificar sem duplicar entradas." };
  }
  if (!data || data.products !== items.length || !Number.isSafeInteger(data.units)) {
    return { retry: true, error: "Resultado não confirmado. Reenvie o mesmo lote para verificar." };
  }
  for (const path of ["/estoque", "/estoque/movimentacoes", "/estoque/reposicao", "/saidas", "/saidas/nova", "/saidas/modelos", "/dashboard"]) revalidatePath(path);
  revalidatePath("/estoque/[id]", "page");
  return { success: `Reposição recebida: ${data.products} produtos, ${data.units} unidades registradas.` };
}
