import { after } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { isValidAdditionalWarranty } from "@/lib/maintenance/additional-warranty";
import { signatureStrokes } from "@/lib/maintenance/digital-warranty";
import { hashWarrantySecret,warrantyPdfLink,type WarrantyRequest } from "@/lib/maintenance/digital-warranty-server";
const secret=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const input=z.discriminatedUnion("action",[
 z.object({action:z.literal("read"),token:secret}),
 z.object({action:z.literal("sign"),token:secret,copy:secret,accepted:z.literal(true),signer:z.string().trim().min(2).max(120).regex(/^[\p{Script=Latin}\p{M} .'-]+$/u),strokes:signatureStrokes}),
 z.object({action:z.literal("copy"),copy:secret})
]);
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow"};
const reply=(value:object,status=200)=>Response.json(value,{status,headers});
async function limitedJson(request:Request) {
 const reader=request.body?.getReader();
 if(!reader) throw Error();
 const decoder=new TextDecoder();
 let total=0,text="";
 for(;;) {
  const {done,value}=await reader.read();
  if(done) break;
  total+=value.byteLength;
  if(total>60000){ await reader.cancel(); throw Error(); }
  text+=decoder.decode(value,{stream:true});
 }
 return JSON.parse(text+decoder.decode());
}
export async function POST(request:Request) {
 if(request.headers.get("origin") !== new URL(request.url).origin) return reply({error:"Origem inválida."},403);
 try {
  const admin=createAdminClient();
  const ip=process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for") : null;
  const shard=parseInt(hashWarrantySecret(ip?.slice(0,100)??"local").slice(0,2),16);
  const limit=await admin.rpc("allow_digital_warranty_request",{p_shard:shard});
  if(!limit.data) return reply({error:"Aguarde um minuto e tente novamente."},429);
  const cap=await admin.rpc("allow_digital_warranty_request",{p_shard:256});
  if(!cap.data) return reply({error:"Aguarde um minuto e tente novamente."},429);
  const raw=await limitedJson(request).catch(()=>null);
  const parsed=input.safeParse(raw);
  if(!parsed.success) return reply({error:"Confira os dados do termo e da assinatura."},400);
  const value=parsed.data;
  if(value.action==="copy") {
   const {data}=await admin.from("digital_warranty_requests").select("*").eq("copy_hash",hashWarrantySecret(value.copy))
    .gte("signed_at",new Date(Date.now()-7*86400000).toISOString()).maybeSingle<WarrantyRequest>();
   if(!data) return reply({error:"Cópia indisponível. Solicite o PDF à assistência."},404);
   try { return reply({url:await warrantyPdfLink(data)}); }
   catch { return reply({signed:true,error:"Assinatura registrada. Tente obter o PDF novamente."},503); }
  }
  const hash=hashWarrantySecret(value.token);
  if(value.action==="sign") {
   if(!/^[\x20-\x7e\xa0-\xff]+$/.test(value.signer.normalize("NFC"))) return reply({error:"Revise os caracteres do nome para o PDF."},400);
   if(value.copy===value.token) return reply({error:"Credencial inválida."},400);
   const {data,error}=await admin.rpc("sign_digital_warranty",{p_hash:hash,p_copy:hashWarrantySecret(value.copy),p_signer:value.signer.normalize("NFC"),p_strokes:value.strokes});
   if(error) return reply({error:"Não foi possível confirmar. Tente novamente."},503);
   if(!data) return reply({error:"Link expirado, alterado ou já usado. Solicite outro à assistência."},409);
   after(async () => {
    try {
     const row=await admin.from("digital_warranty_requests").select("*").eq("id",data).maybeSingle<WarrantyRequest>();
     if(row.data && !row.data.pdf_hash) await warrantyPdfLink(row.data);
    } catch { /* A próxima consulta pode retomar a geração. */ }
   });
   return reply({signed:true});
  }
  const {data}=await admin.from("digital_warranty_requests").select("*").eq("token_hash",hash)
   .is("revoked_at",null).is("signed_at",null).gt("expires_at",new Date().toISOString()).maybeSingle<WarrantyRequest>();
  if(!data) return reply({error:"Link indisponível. Solicite outro à assistência."},404);
  const {data:source}=await admin.rpc("digital_warranty_source",{p_org:data.organization_id,p_order:data.order_id});
  if(!source || data.document.version!==2 || source.revision!==data.source.revision ||
    !isValidAdditionalWarranty(data.source.additionalAmount,data.source.additionalUnit) ||
    source.additionalAmount!==data.source.additionalAmount || source.additionalUnit!==data.source.additionalUnit ||
    Object.keys(data.source).some(key=>key!=="settings" && source[key]!==data.source[key as keyof typeof data.source]))
    return reply({error:"Os dados do termo mudaram. Solicite outro link."},409);
  return reply({document:data.document,id:data.id});
 } catch { return reply({error:"Não foi possível abrir o termo agora. Tente novamente."},503); }
}
