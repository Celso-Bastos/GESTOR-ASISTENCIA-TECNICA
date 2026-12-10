import { z } from "zod";
import { additionalWarrantyLabel,type AdditionalWarrantyUnit } from "./additional-warranty";
const line = (max: number) => z.string().trim().min(1).max(max);
const digits = (value: string) => value.replace(/\D/g,"");
export function validTaxId(value: string) {
 const id = digits(value);
 if (!/^\d{11}$|^\d{14}$/.test(id) || /^(\d)\1+$/.test(id)) return false;
 const check = (length: number) => {
   const sum = [...id.slice(0,length)].reduce((n,d,i) => n + Number(d) *
     (id.length === 11 ? length+1-i : (length-i-1)%8+2),0);
   const remainder = sum%11;
   return Number(id[length]) === (remainder<2 ? 0 : 11-remainder);
 };
 return check(id.length-2) && check(id.length-1);
}
export const warrantySettings = z.object({
 trade: line(120), legal: line(120), tax: line(22).refine(validTaxId,"Informe um CPF ou CNPJ válido."),
 phone: line(25), whatsapp: z.string().trim().max(25), email: z.union([z.literal(""),z.email()]),
 address: line(220), city: line(100), state: z.string().trim().toUpperCase().regex(/^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/),
 extra: z.string().trim().max(400)
});
export type WarrantySettings = z.infer<typeof warrantySettings>;
export type WarrantySource = {
 settings: WarrantySettings; revision: string; number: string; status: string; delivered: string | null;
 completed: string | null; warranty: boolean; additionalAmount: number | null; additionalUnit: AdditionalWarrantyUnit | null; customer: string; phone: string | null; brand: string | null; model: string;
};
export type WarrantyDocument = { version: number; business: string; order: string; sections: { title: string; lines: string[] }[]; acceptance: string };
export const warrantyConditions = ["Riscos profundos","Oxidação","Listras na tela","Marcas de água","Telas trincadas","Trincos internos","Manchas na tela","Flex rasgados","Trilha danificada","Aro danificado"];
const date = (value: string | null) => value ? new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeZone:"America/Sao_Paulo"}).format(new Date(value)) : "Não informada";
export function buildDigitalWarranty(source: WarrantySource, service: string, parts: string): WarrantyDocument {
 const s = source.settings;
 return { version: 2, business:s.trade, order: source.number, sections: [
  {title:"Identificação da assistência",lines:[s.trade,s.legal,"CPF/CNPJ: "+s.tax,s.address+", "+s.city+" - "+s.state,
   "Telefone: "+s.phone,...(s.whatsapp?["WhatsApp: "+s.whatsapp]:[]),...(s.email?["E-mail: "+s.email]:[])]},
  {title:"Cliente e ordem de serviço",lines:[source.customer,"OS: "+source.number,
   "Aparelho: "+[source.brand,source.model].filter(Boolean).join(" "),
   "Conclusão: "+date(source.completed),"Entrega: "+date(source.delivered),"Serviço realizado: "+service,
   ...(parts?["Peças substituídas: "+parts]:[])]},
  {title:"Cobertura e garantia legal",lines:[
   "A garantia cobre vícios do serviço realizado e das peças fornecidas pela assistência.",
   "Para produtos e serviços duráveis, o prazo legal para reclamar de vícios aparentes ou de fácil constatação é de 90 dias, contado da entrega efetiva do produto ou do término do serviço, conforme aplicável. Para vício oculto, a contagem começa quando o defeito se torna evidente."]},
  {title:"Garantia contratual adicional",lines:[
   source.additionalAmount == null || !source.additionalUnit
    ? "Não consta nesta ordem de serviço prazo de garantia contratual adicional. A garantia legal e os demais direitos do consumidor permanecem preservados."
    : source.additionalAmount === 0
      ? "Não foi oferecida garantia contratual adicional. A garantia legal e os demais direitos do consumidor permanecem preservados."
      : additionalWarrantyLabel(source.additionalAmount,source.additionalUnit)+" de garantia contratual adicional, contada após o prazo legal aplicável, para o serviço e as peças fornecidas nesta OS. Essa extensão não reduz a garantia legal."]},
  {title:"Condições que podem limitar a cobertura",lines:[
   "As condições abaixo podem limitar a cobertura do defeito reclamado apenas quando o dano for posterior e houver relação comprovada com esse defeito. A presença isolada de uma condição não invalida a garantia nem exclui a responsabilidade por vícios do reparo ou das peças.",
   warrantyConditions.join("; ")+"."]},
  {title:"Atendimento e direitos do consumidor",lines:[
   "Entre em contato pelos canais indicados, informe o número da OS e apresente o aparelho para avaliação. Este termo preserva os direitos previstos na legislação de defesa do consumidor.",
   ...(s.extra?[s.extra]:[]),
   "Os dados e a assinatura são usados para documentar o aceite e exercer ou defender direitos. A assistência deve limitar o acesso e a retenção às finalidades e aos prazos aplicáveis."]}],
  acceptance:"Declaro que tive acesso ao termo de garantia apresentado, li suas condições e estou ciente das informações nele descritas, sem prejuízo dos meus direitos previstos em lei." };
}
export const signatureStrokes = z.array(z.array(z.tuple([z.number().int().min(0).max(1000),z.number().int().min(0).max(1000)])).min(2).max(600)).min(1).max(40)
 .refine(strokes => strokes.flat().length <= 1800 && strokes.some(stroke => stroke.some(([x,y]) => Math.hypot(x-stroke[0][0],y-stroke[0][1]) >= 10)));
export type SignatureStrokes = z.infer<typeof signatureStrokes>;
