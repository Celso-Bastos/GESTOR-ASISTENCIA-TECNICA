"use client";
import { useActionState,useRef,useState } from "react";
import { saveDigitalWarranty,prepareDigitalWarranty,manageDigitalWarranty } from "@/lib/maintenance/digital-warranty-actions";
import { buildDigitalWarranty,type WarrantySettings } from "@/lib/maintenance/digital-warranty";
const field="min-h-11 w-full rounded border border-line-strong bg-surface px-3 py-2 text-base";
const button="min-h-11 rounded-md border border-line-strong px-3 py-2 font-semibold focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";
const fields=[["trade","Nome fantasia",120],["legal","Razão social",120],["tax","CPF ou CNPJ",22],["phone","Telefone comercial",25],["whatsapp","WhatsApp de atendimento",25],["email","E-mail",150],["address","Endereço",220],["city","Cidade",100],["state","UF",2]] as const;

export function DigitalWarrantySettingsForm({initial,editable}:{initial:Partial<WarrantySettings>;editable:boolean}){
 const [state,action,pending]=useActionState(saveDigitalWarranty,{});
 const settings=initial as WarrantySettings;
 const preview=initial.tax ? buildDigitalWarranty({settings,revision:"",number:"Exemplo",status:"",delivered:null,completed:null,warranty:true,additionalAmount:null,additionalUnit:null,customer:"Cliente de exemplo",phone:null,brand:null,model:"Aparelho de exemplo"},"Descrição do serviço","") : null;
 return <section className="grid gap-3 rounded-md border border-line bg-surface p-4">
  <h2 className="text-lg font-semibold">Configuração do termo de garantia digital</h2>
  {editable ? <form action={action} className="grid gap-3">
   <div className="grid gap-3 sm:grid-cols-2">
    {fields.map(([key,label,max])=><label className="grid gap-1" key={key}>{label}<input className={field} name={key} maxLength={max}
     type={key==="email"?"email":key==="phone"||key==="whatsapp"?"tel":"text"}
     required={key!=="email" && key!=="whatsapp"} defaultValue={initial[key]??""}/></label>)}
   </div>
   <label className="grid gap-1">Informações complementares de atendimento<textarea className={field} name="extra" maxLength={400} defaultValue={initial.extra??""}/></label>
   <button className={button+" w-fit"} disabled={pending}>{pending?"Salvando…":"Salvar configurações"}</button>
   {state.error && <p role="alert" className="text-danger">{state.error}</p>}
   {state.success && <p role="status">{state.success}</p>}
  </form> : <p>A configuração é administrada pelo proprietário ou administrador.</p>}
  {preview && <details className="grid gap-2">
   <summary className="min-h-11 cursor-pointer py-2 font-semibold">Pré-visualizar termo salvo</summary>
   {preview.sections.map(section=><div key={section.title} className="py-2"><h3 className="font-semibold">{section.title}</h3>
    {section.lines.map((line,i)=><p className="break-words" key={i}>{line}</p>)}</div>)}
   <p>{preview.acceptance}</p>
  </details>}
 </section>;
}

export type WarrantyHistoryItem={id:string;expired:boolean;prepared_at:string;expires_at:string;revoked_at:string|null;signed_at:string|null;pdf_at:string|null;pdf_hash:string|null;manual_sent_at:string|null;phone:string|null;additionalAmount:number|null;additionalUnit:string|null};
const when=(date:string)=>new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"}).format(new Date(date));
function whatsApp(phone:string|null,message:string){
 const digits=phone?.replace(/\D/g,"")??"";
 const number=/^[1-9][0-9][2-9][0-9]{7,8}$/.test(digits)?"55"+digits:digits;
 return /^55[1-9][0-9][2-9][0-9]{7,8}$/.test(number)?"https://wa.me/"+number+"?text="+encodeURIComponent(message):null;
}
export function DigitalWarrantyOrder({order,eligible,history,loadError,additionalAmount,additionalUnit}:{order:string;eligible:boolean;history:WarrantyHistoryItem[];loadError:boolean;additionalAmount:number|null;additionalUnit:string|null}){
 const [prepared,setPrepared]=useState<{url:string;phone:string|null}|null>(null);
 const [current,setCurrent]=useState("");
 const [message,setMessage]=useState("");
 const [signedUrl,setSignedUrl]=useState("");
 const [pending,setPending]=useState(false);
 const busy=useRef(false);
 async function prepare(form:FormData){
  if(busy.current) return;
  busy.current=true;
  setMessage("");setPending(true);
  try{
   const result=await prepareDigitalWarranty(order,form);
   if(result.link){setPrepared({url:result.link,phone:result.phone??null});setMessage("Link pronto. Copie ou envie pela conversa do cliente.");}
   else setMessage(result.error??"Não foi possível preparar o termo.");
  }catch{setMessage("Não foi possível preparar o termo.");}
  finally{busy.current=false;setPending(false);}
 }
 async function manage(id:string,action:"revoke"|"sent"|"pdf"){
  if(busy.current) return;
  busy.current=true;
  setCurrent(id);setSignedUrl("");setPending(true);setMessage("");
  try{
   const result=await manageDigitalWarranty(order,id,action);
   if(result.url)setSignedUrl(result.url);
   else if(result.error)setMessage(result.error);
   else{if(action==="revoke")setPrepared(null);setMessage(action==="revoke"?"Link revogado.":"Envio manual registrado.");}
  }catch{setMessage("Não foi possível concluir a ação.");}
  finally{busy.current=false;setPending(false);}
 }
 const pendingItem=history.find(item=>!item.revoked_at&&!item.signed_at);
 const link=prepared?.url ?? "";
 const signatureChat=whatsApp(prepared?.phone??null,"Leia e assine seu termo de garantia neste link: "+link);
 return <section className="grid gap-3 rounded-md border border-line bg-surface p-4" aria-label="Termo de garantia digital">
  <h2 className="text-lg font-semibold">Termo de garantia digital</h2>
  {loadError && <p role="alert">Não foi possível carregar os termos.</p>}
  {eligible && additionalAmount != null && additionalUnit && !loadError ? <form action={prepare} className="grid gap-2">
   <label className="grid gap-1">Serviço realizado<textarea name="service" minLength={3} maxLength={600} className={field} required /></label>
   <label className="grid gap-1">Peças substituídas (opcional)<input name="parts" maxLength={400} className={field}/></label>
   {pendingItem&&!link&&<p className="text-sm">Para emitir outro link, prepare uma nova solicitação. O link anterior será revogado.</p>}
   <button className={button+" w-fit"} disabled={pending}>{pendingItem?"Preparar novo link":"Preparar termo e link"}</button>
  </form> : <p className="text-sm">{eligible ? "Registre a garantia contratual adicional na OS antes de emitir o termo. Informe zero se não houver extensão." : "Emita o termo após concluir a OS."}</p>}
  {link && <div className="grid gap-2">
   <label className="grid gap-1">Link de assinatura<input className={field} readOnly value={link} onFocus={e=>e.currentTarget.select()} /></label>
   <div className="flex flex-wrap gap-2">
    <button type="button" className={button} onClick={async()=>{try{await navigator.clipboard.writeText(link);setMessage("Link copiado.");}catch{setMessage("Selecione e copie o link no campo acima.");}}}>Copiar link</button>
    {signatureChat && <a className={button} href={signatureChat} target="_blank" rel="noreferrer">Preparar conversa no WhatsApp</a>}
   </div>
  </div>}
  {!history.length&&!loadError&&<p>Nenhum termo preparado.</p>}
  <ul className="grid gap-3">{history.map(item=>{
   const status=item.signed_at?"Assinado":item.revoked_at?"Revogado":item.expired?"Expirado":item.additionalAmount == null || item.additionalAmount!==additionalAmount || item.additionalUnit!==additionalUnit?"Prazo alterado ou não confirmado. Gere outro link.":"Aguardando assinatura";
   const chat=whatsApp(item.phone,"Segue o termo de garantia da sua ordem de serviço.");
   return <li className="grid gap-2 rounded border border-line p-3" key={item.id}>
    <strong>{status}</strong><p className="text-sm">Preparado em {when(item.prepared_at)}{item.signed_at&&" · Assinado em "+when(item.signed_at)}</p>
    {!item.signed_at&&!item.revoked_at&&<button type="button" className={button+" w-fit"} disabled={pending} onClick={()=>manage(item.id,"revoke")}>Revogar link</button>}
    {item.signed_at&&<>
     <p className="text-sm">{item.pdf_at?"PDF gerado":"PDF pendente"} · {item.manual_sent_at?"Envio manual registrado em "+when(item.manual_sent_at):"Envio manual pendente"}</p>
     {item.pdf_hash&&<p className="break-all text-xs">SHA-256 {item.pdf_hash}</p>}
     <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={pending} onClick={()=>manage(item.id,"pdf")}>{item.pdf_at?"Preparar download do PDF":"Gerar PDF"}</button>
      {current===item.id&&signedUrl&&<a className={button} href={signedUrl} rel="noreferrer">Baixar PDF</a>}
      {item.pdf_at&&chat&&<a className={button} href={chat} target="_blank" rel="noreferrer">Abrir conversa do cliente</a>}
      {item.pdf_at&&chat&&!item.manual_sent_at&&<button type="button" className={button} disabled={pending} onClick={()=>manage(item.id,"sent")}>Confirmar envio manual</button>}
     </div>
     {item.pdf_at&&<p className="text-sm">{chat?"Baixe o PDF e anexe o arquivo na conversa do cliente.":"Telefone indisponível ou inválido para WhatsApp."}</p>}
    </>}
   </li>;
  })}</ul>
  {message&&<p role="status">{message}</p>}
 </section>;
}
