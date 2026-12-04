"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/queries";
import { requireOrganization } from "@/lib/organization/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { prepareMaintenancePhoto } from "@/lib/maintenance/device-photo-image";
import { maintenancePhotoBucket, maintenancePhotoPositions, maintenancePhotoStages } from "@/lib/maintenance/device-photos";

const input = z.object({
  orderId: z.uuid(), operationId: z.uuid(),
  position: z.enum(maintenancePhotoPositions), stage: z.enum(maintenancePhotoStages)
});

const retryMessage = "Não foi possível confirmar esta foto. Tente salvar novamente neste pop-up.";

export async function saveMaintenancePhoto(formData: FormData): Promise<{ saved: true } | { error: string; retry?: true }> {
  const parsed = input.safeParse(Object.fromEntries(formData));
  const file = formData.get("photo");
  if (!parsed.success || !(file instanceof File)) return { error: "Confira os dados da foto." };

  const [user, organization] = await Promise.all([requireAuth(), requireOrganization()]);
  const { orderId, operationId, position, stage } = parsed.data;
  let bytes: Buffer;
  try {
    bytes = await prepareMaintenancePhoto(file);
  } catch {
    return { error: "Use uma imagem JPEG, PNG ou WebP válida dentro do limite indicado." };
  }

  try {
    const admin = createAdminClient();
    const args = {
      p_org: organization.id, p_order: orderId, p_actor: user.id, p_operation: operationId,
      p_position: position, p_stage: stage, p_bytes: bytes.length,
      p_sha256: createHash("sha256").update(bytes).digest("hex")
    };
    const result = await admin.rpc("record_maintenance_photo", { ...args, p_complete: false })
      .single<{ object_path: string; complete: boolean }>();
    if (result.error || !result.data) {
      if (result.error?.code === "40001") return { error: "A situação da OS mudou. Atualize a página antes de registrar a foto." };
      if (result.error?.code === "42501") return { error: "Você não tem acesso a esta manutenção." };
      if (result.error?.code === "22023") return { error: "Esta tentativa pertence a outra foto. Selecione a imagem novamente." };
      return { error: retryMessage, retry: true };
    }

    if (!result.data.complete) {
      const bucket = admin.storage.from(maintenancePhotoBucket);
      // The key is tied to this reservation. Never overwrite it.
      try {
        await bucket.upload(result.data.object_path, bytes, { contentType: "image/jpeg", cacheControl: "0", upsert: false });
      } catch {
        // A lost response can still mean the object was written. Verify in SQL below.
      }
      const finalized = await admin.rpc("record_maintenance_photo", { ...args, p_complete: true })
        .single<{ object_path: string; complete: boolean }>();
      if (finalized.error || !finalized.data?.complete) return { error: retryMessage, retry: true };
    }
    revalidatePath(`/manutencoes/${orderId}`);
    return { saved: true };
  } catch {
    return { error: retryMessage, retry: true };
  }
}

export async function recoverMaintenancePhotos(id: string) {
  const orderId = z.uuid().safeParse(id);
  if (!orderId.success) return { error: true };
  const [user, organization] = await Promise.all([requireAuth(), requireOrganization()]);
  try {
    const { data, error } = await createAdminClient().rpc("recover_maintenance_photos", {
      p_org: organization.id, p_order: orderId.data, p_actor: user.id
    });
    if (error || typeof data !== "number") return { error: true };
    if (data > 0) revalidatePath(`/manutencoes/${orderId.data}`);
    return { recovered: data };
  } catch {
    return { error: true };
  }
}
