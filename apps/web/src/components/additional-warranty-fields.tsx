export function AdditionalWarrantyFields({amount,unit}:{amount?:string;unit?:string}){
 const field="min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-base text-foreground focus-visible:ring-2 focus-visible:ring-focus";
 return <fieldset className="grid gap-3 rounded-md border border-line bg-surface p-4">
  <legend className="px-1 text-sm font-semibold">Garantia contratual adicional</legend>
  <div className="grid grid-cols-2 gap-3">
   <label className="grid gap-1 text-sm">Quantidade
    <input className={field} name="additional_warranty_amount" type="number" inputMode="numeric"
     min={0} max={1825} step={1} defaultValue={amount??""} aria-describedby="additional-warranty-help"/>
   </label>
   <label className="grid gap-1 text-sm">Unidade
    <select className={field} name="additional_warranty_unit" defaultValue={unit||"months"}>
     <option value="months">Meses</option><option value="days">Dias</option>
    </select>
   </label>
  </div>
  <p id="additional-warranty-help" className="text-sm text-muted">Campo opcional. Deixar vazio permite emitir o termo digital. Zero confirma ausência de garantia adicional e preserva a garantia legal. Limite de 60 meses ou 1.825 dias.</p>
 </fieldset>;
}
