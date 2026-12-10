import "server-only";
import { requireOrganization } from "@/lib/organization/queries";
import { createClient } from "@/lib/supabase/server";
import type { MaintenanceStatus } from "@/lib/maintenance/status";
import type { ProductCategory } from "@/lib/products/format";

type Customer = { name: string };
export type RecentMaintenance = {
  id: string;
  order_number: string;
  status: MaintenanceStatus;
  created_at: string | null;
  customers: Customer | null;
  devices: { brand: string | null; model: string | null } | null;
};
export type RecentSale = {
  id: string;
  category: ProductCategory;
  custom_model_name: string | null;
  quantity: number;
  total_price: number | string;
  sold_at: string;
  customers: Customer | null;
  product_model_templates: { model_name: string } | null;
};

type ActivitySource = "maintenance_orders" | "product_outflows";

async function loadRecent<Row>(table: ActivitySource, columns: string, relatedModel: string) {
  const organization = await requireOrganization();
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.from(table).select(columns)
      .eq("organization_id", organization.id)
      .is("deleted_at", null)
      .eq("customers.organization_id", organization.id)
      .is("customers.deleted_at", null)
      .eq(`${relatedModel}.organization_id`, organization.id)
      .order("created_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .limit(5)
      .returns<Row[]>();
    if (error) return { rows: [], failed: true };
    return { rows: data ?? [], failed: false };
  } catch {
    return { rows: [], failed: true };
  }
}

export function getRecentMaintenance() {
  return loadRecent<RecentMaintenance>("maintenance_orders",
    "id, order_number, status, created_at, customers(name), devices(brand, model)", "devices");
}

export function getRecentSales() {
  return loadRecent<RecentSale>("product_outflows",
    "id, category, custom_model_name, quantity, total_price, sold_at, customers(name), product_model_templates(model_name)",
    "product_model_templates");
}
