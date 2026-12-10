"use server";
import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/queries";
import { requireOrganization } from "@/lib/organization/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildDigitalWarranty,warrantySettings,type WarrantySource } from "./digital-warranty";
import { isValidAdditionalWarranty } from "./additional-warranty";
import { createWarrantyPdf } from "./digital-warranty-pdf";
import { hashWarrantySecret,warrantyPdfLink,type WarrantyRequest } from "./digital-warranty-server";

export async function saveDigitalWarranty(_state: {error?:string;success?:string}, form:FormData):Promise<{error?:string;success?:string}> {
 const [actor,org]=await Promise.all([requireAuth(),requireOrganization()]);
 if(org.role!=="owner" && org.role!=="admin") return {error:"Apenas administradores podem configurar o termo."};
 const result=warrantySettings.safeParse(Object.fromEntries(form));
 if(!result.success) return {error:`Revise os campos obrigatórios. ${result.error.issues[0]?.message ?? ""}`};
 const {error}=await createAdminClient().rpc("save_digital_warranty_settings",{
  p_org:org.id,p_actor:actor.id,p_details:result.data
 });
 if(error) return {error:"Não foi possível salvar a configuração."};
 revalidatePath("/configuracoes");
 return {success:"Configuração salva."};
}
export async function prepareDigitalWarranty(orderId:string,form:FormData) {
 const [actor,org]=await Promise.all([requireAuth(),requireOrganization()]);
 const parse=z.object({order:z.uuid(),service:z.string().trim().min(3).max(600),parts:z.string().trim().max(400)})
  .safeParse({order:orderId,service:form.get("service"),parts:form.get("parts")??""});
 if(!parse.success) return {error:"Informe o serviço realizado e revise os campos."};
 const admin=createAdminClient();
 const result=await admin.rpc("digital_warranty_source",{p_org:org.id,p_order:orderId});
 const source=result.data as WarrantySource|null;
 if(!source?.customer || ["Cliente não informado","Cliente sem nome"].includes(source.customer) || !source.model || !["pronto_para_entrega","entregue"].includes(source.status))
  return {error:"Confira a configuração do termo e os dados do cliente e do aparelho na OS concluída."};
 if(!isValidAdditionalWarranty(source.additionalAmount,source.additionalUnit))
  return {error:"Revise o prazo de garantia contratual adicional na OS."};
 const document=buildDigitalWarranty(source,parse.data.service,parse.data.parts);
 try { await createWarrantyPdf(document,randomUUID(),source.customer,new Date().toISOString(),[]); }
 catch { return {error:"O termo contém caracteres que o PDF não consegue exibir. Revise os campos."}; }
 const origin=process.env.NEXT_PUBLIC_APP_URL;
 let url:URL;
 try {
   url=new URL("/assinar-garantia",origin);
   if (url.protocol!=="https:" && !(process.env.NODE_ENV!=="production" && url.hostname==="localhost")) throw Error();
 } catch { return {error:"Configure o endereço HTTPS do aplicativo antes de emitir links."}; }
 const token=randomBytes(32).toString("base64url");
 const {data:id,error}=await admin.rpc("prepare_digital_warranty",{
  p_org:org.id,p_order:orderId,p_actor:actor.id,p_token:hashWarrantySecret(token),p_source:source,p_document:document
 });
 if(error || typeof id!=="string") return {error:"Não foi possível preparar o termo. Atualize a OS e tente novamente."};
 url.hash=token;
 revalidatePath(`/manutencoes/${orderId}`);
 return {link:url.toString(),phone:source.phone,id};
}
export async function manageDigitalWarranty(orderId:string,id:string,action:"revoke"|"pdf"|"sent") {
 const org=await requireOrganization();
 if(!z.uuid().safeParse(id).success || !z.uuid().safeParse(orderId).success) return {error:"Termo indisponível."};
 const admin=createAdminClient();
 const {data:order}=await admin.from("maintenance_orders").select("id").eq("id",orderId)
  .eq("organization_id",org.id).is("deleted_at",null).maybeSingle();
 if(!order) return {error:"Termo indisponível."};
 const {data}=await admin.from("digital_warranty_requests").select("*").eq("organization_id",org.id).eq("order_id",orderId).eq("id",id).maybeSingle<WarrantyRequest>();
 if(!data) return {error:"Termo indisponível."};
 try {
  if(action==="pdf") { const url=await warrantyPdfLink(data); revalidatePath(`/manutencoes/${orderId}`); return {url}; }
  if(action!=="revoke" && action!=="sent") return {error:"Ação indisponível."};
  let row=admin.from("digital_warranty_requests").update(action==="revoke"?{revoked_at:new Date().toISOString()}:{manual_sent_at:new Date().toISOString()})
    .eq("id",id).eq("organization_id",org.id).eq("order_id",orderId);
  row=action==="revoke"?row.is("signed_at",null).is("revoked_at",null):row.not("pdf_at","is",null).is("manual_sent_at",null);
  const result=await row.select("id").maybeSingle();
  if(result.error || !result.data) return {error:"O estado do termo mudou. Atualize a OS."};
  revalidatePath(`/manutencoes/${orderId}`);
  return {success:true};
 } catch { return {error:"PDF pendente. Tente gerar novamente."}; }
}
