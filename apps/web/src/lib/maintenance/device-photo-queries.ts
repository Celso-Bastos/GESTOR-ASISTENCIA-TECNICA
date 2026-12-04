import "server-only";
import { requireOrganization } from "@/lib/organization/queries";
import { createClient } from "@/lib/supabase/server";
import type { MaintenancePhotoPosition, MaintenancePhotoStage } from "./device-photos";

export type RecordedMaintenancePhoto = {
  id: string;
  position: MaintenancePhotoPosition;
  stage: MaintenancePhotoStage;
  recorded_at: string;
};

const pageSize = 24;

export async function getMaintenancePhotos(orderId: string, page: number) {
  const organization = await requireOrganization();
  const client = await createClient();
  const start = (page - 1) * pageSize;
  const { data, error } = await client.from("maintenance_photos")
    .select("id, position, stage, recorded_at")
    .eq("organization_id", organization.id).eq("order_id", orderId)
    .not("recorded_at", "is", null).order("recorded_at", { ascending: false }).order("id")
    .range(start, start + pageSize).returns<RecordedMaintenancePhoto[]>();

  return {
    photos: data?.slice(0, pageSize) ?? [],
    hasMore: (data?.length ?? 0) > pageSize,
    error: Boolean(error)
  };
}
