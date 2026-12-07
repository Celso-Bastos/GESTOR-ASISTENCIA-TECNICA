/* eslint-disable @typescript-eslint/no-require-imports -- Node test harness. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,writeFileSync}=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {PDFDocument}=require('pdf-lib');
const {createHash}=require('node:crypto');
function load(name,overrides={}){
 const result={exports:{}};
 const content=readFileSync(path.join(__dirname,'../src/lib/maintenance',name+'.ts'),'utf8');
 const {outputText}=ts.transpileModule(content,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}});
 new Function('module','exports','require',outputText)(result,result.exports,requested=>Object.hasOwn(overrides,requested) ? overrides[requested] : requested.startsWith("./") ? load(requested.slice(2),overrides) : require(requested));
 return result.exports;
}
const model=load('digital-warranty');
const {createWarrantyPdf}=load('digital-warranty-pdf');
const settings={trade:'Assistência Fictícia',legal:'Assistência Fictícia Ltda.',tax:'04.252.011/0001-10',phone:'11999999999',whatsapp:'',email:'',address:'Rua Exemplo, 42',city:'São Paulo',state:'SP',months:3,extra:''};
const source={settings,number:'0042',customer:'Cliente Fictício',brand:'Marca',model:'Modelo',delivered:null,additionalAmount:3,additionalUnit:'months',completed:'2026-12-07T12:00:00Z'};
test('modelo inclui as dez condições, preserva garantia legal e valida os dados',()=>{
 assert.equal(model.warrantySettings.safeParse(settings).success,true);
 assert.equal(model.validTaxId('000.000.000-00'),false);
 assert.equal(model.validTaxId('529.982.247-25'),true);
 assert.equal(model.warrantySettings.safeParse({...settings,tax:'123',address:''}).success,false);
 const doc=model.buildDigitalWarranty(source,'Substituição da tela','Tela do aparelho');
 const text=JSON.stringify(doc);
 for(const condition of model.warrantyConditions) assert.ok(text.includes(condition));
 assert.ok(!/Excesso de cola|Vazamento de luz/i.test(text));
 assert.match(text,/90 dias/);
 assert.match(text,/Garantia contratual adicional/);
 const term=(amount,unit)=>JSON.stringify(model.buildDigitalWarranty({...source,additionalAmount:amount,additionalUnit:unit},'Reparo',''));
 assert.match(term(3,'months'),/3 meses de garantia/);
 assert.match(term(6,'months'),/6 meses de garantia/);
 assert.match(term(30,'days'),/30 dias de garantia/);
 assert.match(term(0,'months'),/Não foi oferecida garantia contratual adicional/);
 assert.match(term(0,'months'),/90 dias/);
 assert.match(term(null,null),/será definido na ordem de serviço/);
 assert.doesNotMatch(term(null,null),/3 meses de garantia/);
 assert.equal(model.signatureStrokes.safeParse([[[0,0],[0,0]]]).success,false);
 assert.equal(model.signatureStrokes.safeParse([[[0,0],[800,400]]]).success,true);
});
test('PDF A4 com assinatura é determinístico para recuperação do upload',async()=>{
 const doc=model.buildDigitalWarranty(source,'Troca da tela e conferência do aparelho. '.repeat(15),'Tela de reposição.');
 const args=[doc,'eb945853-5018-4c8e-aca3-afb878c593a2','Cliente Fictício','2026-12-07T13:00:00Z',[[[12,300],[300,650],[650,120],[880,530]]]];
 const first=await createWarrantyPdf(...args);
 const second=await createWarrantyPdf(...args);
 const hash=value=>createHash('sha256').update(value).digest('hex');
 assert.equal(hash(first),hash(second));
 const pdf=await PDFDocument.load(first);
 assert.ok(pdf.getPageCount()>1);
 for(const p of pdf.getPages()) assert.ok(Math.abs(p.getWidth()-595.28)<.01 && Math.abs(p.getHeight()-841.89)<.01);
 if(process.env.WARRANTY_TEST_PDF)writeFileSync(process.env.WARRANTY_TEST_PDF,first);
});

test('falha após armazenar o PDF é reconciliada sem substituir o objeto',async()=>{
 let stored;
 let writes=0;
 let attempts=0;
 let confirmed;
 const bucket={
  async upload(_key,bytes,options){
   assert.equal(options.upsert,false);
   if(stored)return {error:{statusCode:409}};
   writes++;
   stored=bytes;
   return {error:{message:"Resposta perdida"}};
  },
  async download(){return {data:new Blob([stored])};},
  async createSignedUrl(_key,expiry){
   assert.equal(expiry,120);
   return {data:{signedUrl:"https://storage.example/copia-temporaria"}};
  }
 };
 const builder={
  eq(){return this;},
  is(){
   attempts++;
   if(attempts===1)return {error:{message:"Falha temporária"}};
   return {};
  }
 };
 const admin={storage:{from(name){assert.equal(name,'signed-warranty');return bucket;}},
  from(){return {update(value){confirmed=value;return builder;}}}};
 const {warrantyPdfLink}=load('digital-warranty-server',{
  'server-only':{}, '@/lib/supabase/admin':{createAdminClient:()=>admin}, './digital-warranty-pdf':{createWarrantyPdf}
 });
 const row={id:'request',organization_id:'org',order_id:'order',document:model.buildDigitalWarranty(source,'Reparo de tela',''),
  signer:'Cliente Fictício',strokes:[[[0,0],[500,300]]],signed_at:'2026-12-07T13:00:00Z',pdf_hash:null};
 await assert.rejects(warrantyPdfLink(row),/PDF ainda pendente/);
 assert.equal(await warrantyPdfLink(row),"https://storage.example/copia-temporaria");
 assert.equal(writes,1);
 assert.equal(confirmed.pdf_hash,createHash('sha256').update(stored).digest('hex'));
});

test('reabrir recupera apenas a cópia daquele termo e o teclado produz um traço válido',async t=>{
 const React=require('react');
 const descriptors=new Map();
 const listeners=new Map();
 const records=new Map();
 const calls=[];
 const tokenA='A'.repeat(43), tokenB='B'.repeat(43), receipt='C'.repeat(43);
 const contextA=createHash('sha256').update(tokenA).digest('hex');
 records.set('warranty-copy:'+contextA,receipt);
 records.set('warranty-copy','D'.repeat(43));
 const browser={
  location:{hash:'#'+tokenA,pathname:'/assinar-garantia'},
  history:{state:null,replaceState(value){this.state=value;browser.location.hash='';}},
  addEventListener:(type,callback)=>listeners.set(type,callback),
  removeEventListener:type=>listeners.delete(type)
 };
 const global=(name,value)=>{
  descriptors.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
  Object.defineProperty(globalThis,name,{value,configurable:true});
 };
 global('window',browser);
 global('sessionStorage',{getItem:key=>records.get(key),setItem:(key,value)=>records.set(key,value)});
 global('fetch',async (_path,{body})=>{
  const operation=JSON.parse(body);calls.push(operation);
  return {json:async()=>operation.action==='read' && operation.token===tokenB
   ? {document:model.buildDigitalWarranty(source,'Troca de tela',''),id:'outro'}
   : operation.action==='read' ? {error:'Link usado'}
   : operation.action==='copy' ? {url:'https://storage.example/termo'}
   : {signed:true}};
 });
 t.after(()=>{for(const [name,descriptor] of descriptors){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
 const hooks=[];
 let cursor=0, effect;
 const stubs={
  ...React,
  useRef(value){return hooks[cursor++]??={current:value};},
  useState(initial){const i=cursor++;if(!(i in hooks))hooks[i]=initial;return [hooks[i],value=>{hooks[i]=value;}];},
  useEffect(callback){effect??=callback;}
 };
 const result={exports:{}};
 const file=path.join(__dirname,'../src/app/assinar-garantia/warranty-signer.tsx');
 const {outputText}=ts.transpileModule(readFileSync(file,'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}
 });
 new Function('module','exports','require',outputText)(result,result.exports,requested=>
  requested==='react'?stubs:requested.startsWith('@/')?model:require(requested));
 function view(){cursor=0;return result.exports.WarrantySigner();}
 function find(tree,match){
  if(!React.isValidElement(tree))return;
  if(match(tree))return tree;
  for(const child of React.Children.toArray(tree.props.children)){const found=find(child,match);if(found)return found;}
 }
 const button=(text)=>find(view(),node=>node.type==='button'&&node.props.children===text);
 const flush=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setTimeout(resolve,1));};
 view();
 const cleanup=effect();
 t.after(cleanup);
 await flush();
 assert.deepEqual(calls.map(({action})=>action),['read','copy']);
 assert.equal(calls[1].copy,receipt);
 assert.ok(button('Obter PDF assinado'));
 assert.equal(browser.history.state.warrantyContext,contextA);
 assert.equal(browser.location.hash,'');
 listeners.get('popstate')();
 await flush();
 assert.equal(calls.at(-1).copy,receipt);

 browser.location.hash='#'+tokenB;
 listeners.get('hashchange')();
 await flush();
 assert.deepEqual(calls.at(-1),{action:'read',token:tokenB});
 assert.equal(button('Obter PDF assinado'),undefined);
 const box=()=>find(view(),node=>node.type==='svg');
 const key=(key,shiftKey=false)=>box().props.onKeyDown({key,shiftKey,preventDefault(){}});
 assert.equal(box().props.tabIndex,0);
 key(' ');key('ArrowDown');key('ArrowRight',true);key(' ');
 find(view(),node=>node.type==='input'&&node.props.autoComplete==='name').props.onChange({target:{value:'Cliente Fictício'}});
 const checkbox=find(view(),node=>node.type==='input'&&node.props.type==='checkbox');
 assert.equal(checkbox.props.checked,false);
 checkbox.props.onChange({target:{checked:true}});
 await button('Assinar e finalizar termo').props.onClick();
 const submission=calls.at(-1);
 assert.equal(submission.token,tokenB);
 assert.notEqual(submission.copy,receipt);
 assert.deepEqual(submission.strokes,[[[500,500],[500,520],[505,520]]]);
 assert.equal(records.get('warranty-copy:'+contextA),receipt);
});

test('prazo adicional distingue ausência, limpeza, zero e edição sem alteração',()=>{
 const {readAdditionalWarranty}=load('additional-warranty');
 const form=(values)=>{const data=new FormData();for(const [key,value] of Object.entries(values))data.set(key,value);return data;};
 const input=(amount,unit='months')=>({additional_warranty_amount:amount,additional_warranty_unit:unit});
 assert.deepEqual(readAdditionalWarranty(form({notes:'observação'})),{});
 assert.deepEqual(readAdditionalWarranty(form(input(''))),{additional_warranty_amount:null,additional_warranty_unit:null});
 assert.deepEqual(readAdditionalWarranty(form(input('0'))),{additional_warranty_amount:0,additional_warranty_unit:'months'});
 assert.equal(readAdditionalWarranty(form(input('30','days'))).additional_warranty_amount,30);
 assert.equal(readAdditionalWarranty(form(input('6'))).additional_warranty_amount,6);
 assert.deepEqual(readAdditionalWarranty(form({...input('3'),original_additional_warranty_amount:'3',original_additional_warranty_unit:'months'}),{keepUnchanged:true}),{});
 for(const value of [input('1.5'),input('-1'),input('61'),input('1826','days'),input('3','years')]) {
  assert.throws(()=>readAdditionalWarranty(form(value)));
 }
});
