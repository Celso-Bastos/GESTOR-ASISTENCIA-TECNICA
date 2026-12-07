import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { createWarrantyPdf } from "./digital-warranty-pdf";
import type { SignatureStrokes, WarrantyDocument, WarrantySource } from "./digital-warranty";

export const hashWarrantySecret = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export type WarrantyRequest = {
 id:string; organization_id:string; order_id:string; source:WarrantySource; document:WarrantyDocument;
 signer:string|null; strokes:SignatureStrokes|null; signed_at:string|null; revoked_at:string|null;
 expires_at:string; prepared_at:string; pdf_at:string|null; pdf_hash:string|null; manual_sent_at:string|null;
};
export async function warrantyPdfLink(row: WarrantyRequest) {
 if (!row.signer || !row.strokes || !row.signed_at) throw Error("Termo ainda não assinado.");
 const admin = createAdminClient();
 const bucket = admin.storage.from("signed-warranty");
 const path = `${row.organization_id}/${row.order_id}/${row.id}.pdf`;
 if (!row.pdf_hash) {
   const bytes = await createWarrantyPdf(row.document,row.id,row.signer,row.signed_at,row.strokes);
   const digest = hashWarrantySecret(bytes);
   const {error} = await bucket.upload(path, Buffer.from(bytes), {contentType:"application/pdf",upsert:false,cacheControl:"0"});
   if (error) {
     const existing = await bucket.download(path);
     if (!existing.data || hashWarrantySecret(new Uint8Array(await existing.data.arrayBuffer())) !== digest) throw Error("PDF ainda pendente.");
   }
   const update = await admin.from("digital_warranty_requests").update({pdf_hash:digest,pdf_at:new Date().toISOString()})
     .eq("id",row.id).eq("organization_id",row.organization_id).is("pdf_hash",null);
   if(update.error) throw Error("PDF ainda pendente.");
 }
 const signed = await bucket.createSignedUrl(path,120,{download:"termo-de-garantia.pdf"});
 if (!signed.data) throw Error("PDF indisponível.");
 return signed.data.signedUrl;
}
