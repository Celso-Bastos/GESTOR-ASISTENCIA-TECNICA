import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { formatCivilDateBR, getTodayCivilDate } from "@/lib/civil-date";
import { getRecentMaintenance, getRecentSales, type RecentMaintenance, type RecentSale } from "@/lib/dashboard/recent-activity";
import { MaintenanceStatusBadge } from "../manutencoes/maintenance-status-badge";
import { MoneyDisplay } from "../saidas/money-display";
import { ProductCategoryBadge } from "../saidas/product-category-badge";

const linkClass = "inline-flex min-h-11 items-center px-1 text-sm font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent";

function ActivityPanel({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-md border border-line bg-surface p-4 shadow-sm sm:p-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
        <h3 className="text-lg font-semibold text-foreground">{title}</h3>
        <Link href={href} className={linkClass} aria-label={href === "/manutencoes" ? "Ver todas as manutenções" : "Ver todas as saídas"}>Ver todas</Link>
      </div>
      {children}
    </section>
  );
}

export function RecentMaintenanceList({ rows, failed }: { rows: RecentMaintenance[]; failed: boolean }) {
  if (failed) return <p role="alert" className="text-sm text-danger">Não foi possível carregar as manutenções recentes.</p>;
  if (!rows.length) return <p className="text-sm text-muted">Nenhuma manutenção cadastrada até o momento.</p>;
  return (
    <ol className="divide-y divide-line">
      {rows.map(row => {
        const device = [row.devices?.brand, row.devices?.model].filter(Boolean).join(" ");
        return (
          <li key={row.id} className="grid gap-1 py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <Link href={`/manutencoes/${row.id}`} className={linkClass + " break-all"}>OS #{row.order_number}</Link>
              <MaintenanceStatusBadge status={row.status} />
            </div>
            <p className="break-words text-sm font-medium text-body">{device || "Aparelho não informado"}</p>
            <p className="break-words text-sm text-muted">{row.customers?.name || "Cliente não informado"}</p>
            {row.created_at && <time dateTime={row.created_at} className="text-xs text-muted">
              Registrada em {formatCivilDateBR(getTodayCivilDate(new Date(row.created_at)))}
            </time>}
          </li>
        );
      })}
    </ol>
  );
}

export function RecentSalesList({ rows, failed }: { rows: RecentSale[]; failed: boolean }) {
  if (failed) return <p role="alert" className="text-sm text-danger">Não foi possível carregar as saídas recentes.</p>;
  if (!rows.length) return <p className="text-sm text-muted">Nenhuma saída cadastrada até o momento.</p>;
  return (
    <ol className="divide-y divide-line">
      {rows.map(row => {
        const model = row.product_model_templates?.model_name || row.custom_model_name || "Modelo não informado";
        return (
          <li key={row.id} className="grid gap-1 py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <Link href={`/saidas/${row.id}/editar`} aria-label={`Abrir saída de ${model}`}
                className={linkClass + " min-w-0 break-words"}>{model}</Link>
              <span className="max-w-full whitespace-nowrap text-sm font-semibold tabular-nums text-foreground"><MoneyDisplay value={row.total_price} /></span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-body">
              <ProductCategoryBadge category={row.category} /><span>Qtd. {row.quantity}</span>
            </div>
            {row.customers?.name && <p className="break-words text-sm text-muted">{row.customers.name}</p>}
            <time dateTime={row.sold_at} className="text-xs text-muted">Venda em {formatCivilDateBR(row.sold_at)}</time>
          </li>
        );
      })}
    </ol>
  );
}

async function MaintenanceContent() {
  return <RecentMaintenanceList {...await getRecentMaintenance()} />;
}

async function SalesContent() {
  return <RecentSalesList {...await getRecentSales()} />;
}

function ActivityLoading({ label }: { label: string }) {
  return <p role="status" className="min-h-24 py-2 text-sm text-muted">{label}</p>;
}

export function RecentActivity() {
  return (
    <section aria-labelledby="recent-activity" className="grid min-w-0 gap-3">
      <div>
        <h2 id="recent-activity" className="text-xl font-semibold text-foreground">Atividades recentes</h2>
        <p className="mt-1 text-sm text-muted">Acompanhe as últimas manutenções e vendas registradas na assistência.</p>
        <p className="text-sm text-muted">As listas mostram os últimos cadastros para qualquer período financeiro selecionado.</p>
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <ActivityPanel title="Manutenções recentes" href="/manutencoes">
          <Suspense fallback={<ActivityLoading label="Carregando manutenções recentes…" />}><MaintenanceContent /></Suspense>
        </ActivityPanel>
        <ActivityPanel title="Saídas recentes" href="/saidas">
          <Suspense fallback={<ActivityLoading label="Carregando saídas recentes…" />}><SalesContent /></Suspense>
        </ActivityPanel>
      </div>
    </section>
  );
}
