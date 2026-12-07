import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { SignatureStrokes, WarrantyDocument } from "./digital-warranty";
export async function createWarrantyPdf(document: WarrantyDocument, id: string, signer: string, signedAt: string, strokes: SignatureStrokes) {
 const pdf = await PDFDocument.create({updateMetadata:false});
 pdf.setTitle("Termo de Garantia - "+document.order);
 pdf.setCreationDate(new Date(signedAt));
 pdf.setModificationDate(new Date(signedAt));
 const font = await pdf.embedFont(StandardFonts.Helvetica);
 const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
 let page = pdf.addPage([595.28,841.89]);
 let y = 785;
 const margin = 48;
 function space(height: number) {
   if (y-height<55) { page=pdf.addPage([595.28,841.89]); y=785; }
 }
 function text(value: string, size=11, isBold=false) {
   const face = isBold?bold:font;
   const draw = (line: string) => { space(size+5); page.drawText(line,{x:margin,y,size,font:face,color:rgb(.1,.15,.2)}); y-=size+5; };
   let line = "";
   for (const word of value.split(/\s+/u)) {
     const candidate = line ? line+" "+word : word;
     if (face.widthOfTextAtSize(candidate,size) <= 499) { line=candidate; continue; }
     if(line) draw(line);
     line="";
     for (const character of word) {
       if (face.widthOfTextAtSize(line+character,size)>499) { draw(line); line=""; }
       line+=character;
     }
   }
   if(line) draw(line);
 }
 text("Termo de Garantia",25,true); y-=9;
 for(const section of document.sections) {
   space(38); text(section.title,13,true);
   for(const line of section.lines) text(line);
   y-=12;
 }
 text("Aceite eletrônico",13,true);
 text(document.acceptance);
 space(150);
 y-=16;
 text("Assinatura eletrônica simples",13,true);
 const top=y-4;
 page.drawRectangle({x:margin,y:top-72,width:250,height:72,borderWidth:.7,borderColor:rgb(.7,.75,.8)});
 for(const stroke of strokes) {
   for(let i=1;i<stroke.length;i++) {
     const point = ([x, py]: [number,number]) => ({x:margin+5+x*.24,y:top-5-py*.062});
     page.drawLine({start:point(stroke[i-1]),end:point(stroke[i]),thickness:1.25,color:rgb(.05,.16,.23)});
   }
 }
 y=top-91;
 text(signer+" - "+new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"medium",timeZone:"America/Sao_Paulo"}).format(new Date(signedAt)));
 text("Identificador: "+id+" | Modelo: "+document.version);
 text("A integridade desta cópia pode ser conferida pelo SHA-256 registrado pela assistência.");
 const pages=pdf.getPages();
 pages.forEach((p,i)=>p.drawText(`${i+1} / ${pages.length}`,{x:515,y:32,size:9,font}));
 return pdf.save();
}
