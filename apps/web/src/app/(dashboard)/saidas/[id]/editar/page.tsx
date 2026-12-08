import { getActiveCustomerForPicker } from "../../../clientes/actions";
import { notFound } from "next/navigation";
import { getProductOutflowById, getProductModelTemplates } from "../../actions";
import { ProductOutflowForm } from "../../product-outflow-form";
export default async function EditarSaidaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [outflow, templates] = await Promise.all([
    getProductOutflowById(id), getProductModelTemplates({ includeInactive: true })
  ]);
  if (!outflow) notFound();
  const customer = outflow.customer_id ? await getActiveCustomerForPicker(outflow.customer_id) : null;
  return <section className="grid gap-6">
    <h1 className="text-2xl font-semibold">Editar venda/saída</h1>
    <ProductOutflowForm outflow={outflow} customer={customer} templates={templates} today={outflow.sold_at} />
  </section>;
}
