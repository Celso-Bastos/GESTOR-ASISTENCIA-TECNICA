import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireOrganization } from "@/lib/organization/queries";
import type { WarrantySettings } from "./digital-warranty";
import type { WarrantyHistoryItem } from "@/components/digital-warranty-admin";

export async function getDigitalWarrantySettings(){
 const org=await requireOrganization();
 const {data,error}=await createAdminClient().from("digital_warranty_settings").select("details").eq("organization_id",org.id).maybeSingle<{details:WarrantySettings}>();
 return {settings:data?.details??{trade:org.name,phone:org.phone??"",city:org.service_city??""},error:Boolean(error)};
}
export async function getDigitalWarrantyHistory(order:string){
 const org=await requireOrganization();
 const {data,error}=await createAdminClient().from("digital_warranty_requests")
   .select("id,prepared_at,expires_at,revoked_at,signed_at,pdf_at,pdf_hash,manual_sent_at,phone:source->>phone,additionalAmount:source->additionalAmount,additionalUnit:source->>additionalUnit,documentVersion:document->>version")
   .eq("organization_id",org.id).eq("order_id",order).order("prepared_at",{ascending:false})
   .returns<Omit<WarrantyHistoryItem,"expired">[]>();
 const now=Date.now();
 return {history:(data??[]).map(item=>({...item,expired:Date.parse(item.expires_at)<=now})),error:Boolean(error)};
}
