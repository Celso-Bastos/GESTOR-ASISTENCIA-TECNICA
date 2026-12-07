"use client";
import { useEffect,useRef,useState,type PointerEvent,type KeyboardEvent } from "react";
import { signatureStrokes,type WarrantyDocument,type SignatureStrokes } from "@/lib/maintenance/digital-warranty";
const api=async (payload:object)=>{
 const res=await fetch("/api/garantia-digital",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
 return res.json();
};
function newSecret(){
 return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
const button="min-h-11 rounded-md bg-teal-700 px-4 py-2 font-semibold text-white focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50";

export function WarrantySigner(){
 const token=useRef("");
 const copy=useRef("");
 const busy=useRef(false);
 const active=useRef<number|null>(null);
 const context=useRef("");
 const keyboardDown=useRef(false);
 const cursor=useRef<[number,number]>([500,500]);
 const drawing=useRef<SignatureStrokes>([]);
 const [ink,setInk]=useState<SignatureStrokes>([]);
 const [cursorPoint,setCursorPoint]=useState<[number,number]>([500,500]);
 const [keyboardActive,setKeyboardActive]=useState(false);
 const [document,setDocument]=useState<WarrantyDocument|null>(null);
 const [id,setId]=useState("");
 const [name,setName]=useState("");
 const [accepted,setAccepted]=useState(false);
 const [error,setError]=useState("");
 const [pending,setPending]=useState(false);
 const [signed,setSigned]=useState(false);
 useEffect(()=>{
  const browser=window;
  let generation=0;
  async function start(){
   const current=++generation;
   const fragment=window.location.hash.slice(1);
   token.current="";
   copy.current="";
   context.current="";
   let key="";
   try {
    if(fragment) {
     const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(fragment));
     key=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");
    } else {
     const stored:unknown=window.history.state?.warrantyContext;
     if(typeof stored==="string" && /^[a-f0-9]{64}$/.test(stored)) key=stored;
    }
    if(current!==generation)return;
    context.current=key;
    token.current=fragment;
    copy.current="";
    try { if(key) copy.current=sessionStorage.getItem("warranty-copy:"+key)??""; } catch {}
    if(fragment) window.history.replaceState({...window.history.state,warrantyContext:key},"",window.location.pathname);
    setDocument(null);setSigned(false);setError("");setName("");setAccepted(false);
    active.current=null;keyboardDown.current=false;setKeyboardActive(false);
    drawing.current=[];setInk([]);
    if(fragment) {
     const result=await api({action:"read",token:fragment});
     if(current!==generation)return;
     if(result.document){setDocument(result.document);setId(result.id);return;}
     if(!copy.current){setError(result.error);return;}
    }
    if(copy.current) {
     const result=await api({action:"copy",copy:copy.current});
     if(current!==generation)return;
     if(result.url || result.signed) {token.current="";setSigned(true);}
     else setError(result.error??"A cópia não está disponível.");
    } else setError("Abra o link fornecido pela assistência.");
   } catch {
    if(current===generation) setError("Não foi possível abrir o termo. Tente acessar pelo link novamente.");
   }
  }
  void start();
  const navigate=()=>{void start();};
  window.addEventListener("hashchange",navigate);
  window.addEventListener("popstate",navigate);
  return ()=>{generation++;browser.removeEventListener("hashchange",navigate);browser.removeEventListener("popstate",navigate);};
 },[]);
 function point(event:PointerEvent<SVGSVGElement>):[number,number]{
  const r=event.currentTarget.getBoundingClientRect();
  return [Math.round(Math.min(1000,Math.max(0,(event.clientX-r.left)/r.width*1000))),
   Math.round(Math.min(1000,Math.max(0,(event.clientY-r.top)/r.height*1000)))];
 }
 function begin(point:[number,number]){
  if(drawing.current.length>=40 || drawing.current.flat().length>=1799)return false;
  drawing.current=[...drawing.current,[point]];
  setInk(drawing.current);
  return true;
 }
 function append(point:[number,number]){
  const stroke=drawing.current.at(-1);
  if(!stroke || stroke.length>=600 || drawing.current.flat().length>=1800)return;
  const last=stroke.at(-1);
  if(last && Math.hypot(point[0]-last[0],point[1]-last[1])<3)return;
  drawing.current=[...drawing.current.slice(0,-1),[...stroke,point]];
  setInk(drawing.current);
 }
 function completeStroke(){
  drawing.current=drawing.current.filter(stroke=>stroke.length>1);
  setInk(drawing.current);
 }
 function draw(event:PointerEvent<SVGSVGElement>){
  if(active.current===event.pointerId && !busy.current) append(point(event));
 }
 function end(event:PointerEvent<SVGSVGElement>){
  if(active.current!==event.pointerId)return;
  active.current=null;
  completeStroke();
 }
 function finishKeyboard(){
  if(!keyboardDown.current)return;
  keyboardDown.current=false;
  setKeyboardActive(false);
  completeStroke();
 }
 function keyDraw(event:KeyboardEvent<SVGSVGElement>){
  if(busy.current || active.current!==null)return;
  if(event.key==="Escape"){finishKeyboard();return;}
  if(event.key===" " || event.key==="Enter"){
   event.preventDefault();
   if(event.repeat)return;
   if(keyboardDown.current) finishKeyboard();
   else if(begin(cursor.current)){keyboardDown.current=true;setKeyboardActive(true);}
   return;
  }
  const steps:Record<string,[number,number]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
  const direction=steps[event.key];
  if(!direction)return;
  event.preventDefault();
  const step=event.shiftKey?5:20;
  const clamp=(n:number)=>Math.min(1000,Math.max(0,n));
  const next:[number,number]=[clamp(cursor.current[0]+direction[0]*step),clamp(cursor.current[1]+direction[1]*step)];
  cursor.current=next;
  setCursorPoint(next);
  if(keyboardDown.current) append(next);
 }
 async function sign(){
  if(busy.current || !token.current || !accepted || !signatureStrokes.safeParse(ink).success || name.trim().length<2)return;
  busy.current=true;setPending(true);setError("");
  copy.current ||= newSecret();
  const submittedContext=context.current;
  try{
   try{sessionStorage.setItem("warranty-copy:"+context.current,copy.current);}catch{}
   const result=await api({action:"sign",token:token.current,copy:copy.current,accepted,signer:name,strokes:ink});
   if(submittedContext!==context.current)return;
   if(result.signed){token.current="";setSigned(true);}
   else setError(result.error);
  }catch{if(submittedContext===context.current)setError("Resposta incerta. Tente novamente com o mesmo aceite e assinatura.");}
  finally{busy.current=false;setPending(false);}
 }
 async function download(){
  if(busy.current || !copy.current)return;
  const requestedContext=context.current;
  busy.current=true;setPending(true);setError("");
  try{
   const result=await api({action:"copy",copy:copy.current});
   if(requestedContext!==context.current)return;
   if(result.url)window.location.assign(result.url);
   else setError(result.error);
  }catch{setError("Não foi possível obter a cópia agora.");}
  finally{busy.current=false;setPending(false);}
 }
 return <main className="mx-auto grid max-w-2xl gap-5 px-4 py-8 text-foreground">
  <h1 className="text-3xl font-semibold">Termo de Garantia</h1>
  {signed ? <section className="grid gap-4">
   <p>Obtenha a cópia do termo assinado. O acesso à cópia é temporário.</p>
   <button className={button+" w-fit"} disabled={pending} onClick={download}>Obter PDF assinado</button>
  </section> : document ? <>
    <p className="text-sm text-muted">{document.business} · OS {document.order} · Documento {id}</p>
    {document.sections.map(section=><section className="grid gap-2" key={section.title}>
     <h2 className="text-lg font-semibold">{section.title}</h2>
     {section.lines.map((line,index)=><p className="break-words leading-relaxed" key={index}>{line}</p>)}
    </section>)}
    <section className="grid gap-3 border-t border-line pt-4">
     <h2 className="text-lg font-semibold">Assinatura eletrônica simples</h2>
     <label className="grid gap-1">Nome de quem assina
      <input className="min-h-11 rounded border border-line bg-surface p-2" autoComplete="name" maxLength={120} value={name} disabled={pending} onChange={e=>setName(e.target.value)} />
     </label>
     <label className="flex items-start gap-3"><input className="mt-1 size-5 shrink-0" type="checkbox" checked={accepted} disabled={pending} onChange={e=>setAccepted(e.target.checked)}/><span>{document.acceptance}</span></label>
     <p id="signature-instruction">Desenhe com o dedo ou mouse. No teclado, use as setas para mover o cursor e Espaço para iniciar ou parar o traço. Use Shift com as setas para movimentos menores.</p>
     <p className="sr-only" role="status">{keyboardActive?"Desenhando":"Cursor livre"}</p>
     <svg role="application" tabIndex={0} aria-label="Desenhar assinatura" aria-describedby="signature-instruction" viewBox="0 0 1000 1000" preserveAspectRatio="none"
      className="group h-40 w-full touch-none rounded-md border border-line-strong bg-white focus-visible:ring-2 focus-visible:ring-focus"
      onKeyDown={keyDraw} onBlur={finishKeyboard}
      onPointerDown={e=>{if(busy.current || active.current!==null || e.button!==0)return;finishKeyboard();if(!begin(point(e)))return;active.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={draw} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      {ink.map((stroke,index)=><polyline key={index} points={stroke.map(p=>p.join(",")).join(" ")} fill="none" stroke="#101828" strokeWidth="3" vectorEffect="non-scaling-stroke" />)}
      <circle aria-hidden="true" cx={cursorPoint[0]} cy={cursorPoint[1]} r="14" fill="none" stroke={keyboardActive?"#101828":"#2563eb"} strokeWidth="2" vectorEffect="non-scaling-stroke" className="opacity-0 group-focus-visible:opacity-100"/>
     </svg>
     <button type="button" className="min-h-11 w-fit px-2 underline" disabled={pending || !ink.length} onClick={()=>{drawing.current=[];active.current=null;keyboardDown.current=false;setKeyboardActive(false);setInk([]);}}>Limpar assinatura</button>
     <button type="button" className={button} disabled={pending || !accepted || name.trim().length<2 || !signatureStrokes.safeParse(ink).success} onClick={sign}>{pending?"Confirmando…":"Assinar e finalizar termo"}</button>
    </section>
  </> : !error && <p role="status">Carregando termo…</p>}
  {error && <p role="alert" className="text-danger">{error}</p>}
 </main>;
}
