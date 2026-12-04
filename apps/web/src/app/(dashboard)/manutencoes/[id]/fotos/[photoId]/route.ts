import { z } from "zod";
import { requireOrganization } from "@/lib/organization/queries";
import { createClient } from "@/lib/supabase/server";
import { maintenancePhotoBucket } from "@/lib/maintenance/device-photos";

const paramsSchema = z.object({ id: z.uuid(), photoId: z.uuid() });
const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(_request: Request, context: { params: Promise<{ id: string; photoId: string }> }) {
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404, headers });
  const organization = await requireOrganization();
  const client = await createClient();
  const { data, error } = await client.from("maintenance_photos").select("object_path")
    .eq("organization_id", organization.id).eq("order_id", params.data.id)
    .eq("id", params.data.photoId).not("recorded_at", "is", null).maybeSingle();
  if (error || !data) return new Response(null, { status: 404, headers });
  const signed = await client.storage.from(maintenancePhotoBucket).createSignedUrl(data.object_path, 60);
  if (signed.error || !signed.data) return new Response(null, { status: 404, headers });
  return new Response(null, { status: 307, headers: { ...headers, Location: signed.data.signedUrl } });
}
