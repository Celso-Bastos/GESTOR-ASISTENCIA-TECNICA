import {
  activityNames, averageFinancial, financialPercent, sumFinancial,
  type Activity, type FinancialBucket, type FinancialFilter, type FinancialTotals
} from "@/lib/dashboard/financial-summary";
import { formatMaintenanceCents } from "@/lib/maintenance/maintenance-cost";

const money = (value: bigint | null) => value === null ? "—" : formatMaintenanceCents(value);
const count = (value: number) => value.toLocaleString("pt-BR");

function Figure({ label, value, detail, highlight }: {
  label: string; value: string; detail?: string; highlight?: boolean;
}) {
  return (
    <div className={`min-w-0 rounded-md border p-4 ${highlight ? "border-accent-border bg-accent-soft" : "border-line bg-surface"}`}>
      <dt className="text-sm font-medium text-muted">{label}</dt>
      <dd className="mt-2">
        <span className="whitespace-nowrap text-lg font-semibold tabular-nums tracking-tight text-foreground xl:text-xl">{value}</span>
        {detail && <p className="mt-2 text-xs leading-5 text-muted">{detail}</p>}
      </dd>
    </div>
  );
}

const magnitude = (value: bigint) => value < BigInt(0) ? -value : value;
const series = [
  { field: "revenue", label: "Faturamento", color: "bg-teal-600" },
  { field: "cost", label: "Custos registrados", color: "bg-indigo-500" },
  { field: "gross", label: "Resultado apurado", color: "bg-amber-600" }
] as const;

function Evolution({ rows }: { rows: { month: string; totals: FinancialTotals }[] }) {
  const max = rows.reduce((peak, { totals }) => series.reduce((highest, { field }) => {
    const amount = magnitude(totals[field] ?? BigInt(0));
    return amount > highest ? amount : highest;
  }, peak), BigInt(0));

  return (
    <section className="grid gap-3" aria-labelledby="financial-evolution">
      <h3 id="financial-evolution" className="text-base font-semibold text-foreground">Evolução financeira</h3>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-3">
        {rows.map(({ month, totals }) => {
          const [year, number] = month.split("-");
          return <li key={month} className="rounded-md border border-line bg-surface p-4 text-sm text-body">
            <p className="font-semibold text-foreground">{number}/{year}</p>
            <dl className="mt-2 grid gap-3">
              {series.map(({ field, label, color }) => {
                const value = totals[field];
                const width = value === null || max === BigInt(0) ? 0 : Number(magnitude(value) * BigInt(10000) / max) / 100;
                return <div key={field}>
                  <div className="flex flex-wrap justify-between gap-x-2">
                    <dt>{label}{field === "gross" && totals.complete < totals.operations ? " (parcial)" : ""}</dt>
                    <dd className="whitespace-nowrap tabular-nums">{money(value)}</dd>
                  </div>
                  <div aria-hidden="true" className="mt-1 h-1.5 rounded bg-surface-muted">
                    <div className={`h-full rounded ${color}`} style={{ width: `${width}%` }} />
                  </div>
                </div>;
              })}
            </dl>
          </li>;
        })}
      </ul>
    </section>
  );
}

function ActivityResult({ activity, totals }: { activity: Activity; totals: FinancialTotals }) {
  return (
    <article className="min-w-0 rounded-md border border-line bg-surface p-4">
      <h4 className="font-semibold text-foreground">{activityNames[activity]}</h4>
      <dl className="mt-3 grid gap-2 text-sm text-body">
        {[
          ["Faturamento", money(totals.revenue)],
          ["Custos confirmados", money(totals.cost)],
          ["Resultado bruto apurado", money(totals.gross)],
          ["Margem bruta apurada", financialPercent(totals.gross, totals.matchedRevenue)],
          ["Operações", count(totals.operations)],
          ["Com custo confirmado", count(totals.costed)]
        ].map(([label, value]) => (
          <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <dt>{label}</dt><dd className="whitespace-nowrap font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {totals.complete < totals.operations && <p className="mt-3 text-xs text-muted">
        {count(totals.complete)} de {count(totals.operations)} com receita e custo confirmados.
      </p>}
    </article>
  );
}

export function FinancialSummary({ buckets, activity }: { buckets: FinancialBucket[] | null; activity: FinancialFilter }) {
  if (!buckets) return (
    <section aria-labelledby="financial-title" className="grid gap-2">
      <h2 id="financial-title" className="text-xl font-semibold text-foreground">Resumo financeiro</h2>
      <p role="alert" className="rounded-md border border-warning-line bg-warning-soft p-4 text-sm text-warning-emphasis">
        Não foi possível apurar o total completo do período. Os valores estão indisponíveis.
      </p>
    </section>
  );

  const scope = buckets.filter(row => activity === "all" || row.activity === activity);
  const current = scope.filter(row => row.period === "current");
  const total = sumFinancial(current);
  const prior = sumFinancial(scope.filter(row => row.period === "previous"));
  const activities = activity === "all" ? (Object.keys(activityNames) as Activity[]) : [activity];
  const breakdown = activities.map(item => ({ item, totals: sumFinancial(current.filter(row => row.activity === item)) }));
  const months = [...new Set(current.map(row => row.month))].sort();
  const partial = total.complete < total.operations;
  const missingRevenue = total.priced < total.operations || prior.priced < prior.operations;
  const change = missingRevenue
    ? "Comparação indisponível porque há operações sem receita informada."
    : total.revenue === null || prior.revenue === null || prior.revenue <= BigInt(0)
      ? "Sem base comparável no período anterior."
      : `${financialPercent(total.revenue - prior.revenue, prior.revenue)} em relação ao período anterior.`;

  return (
    <section aria-labelledby="financial-title" className="grid min-w-0 gap-6">
      <h2 id="financial-title" className="text-xl font-semibold text-foreground">Resumo financeiro</h2>

      <section className="grid gap-3" aria-labelledby="financial-overview">
        <h3 id="financial-overview" className="text-base font-semibold text-foreground">Resultado geral</h3>
        {!total.operations && <p className="text-sm text-muted">Nenhuma operação elegível neste período.</p>}
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
          <Figure label="Faturamento total" value={money(total.revenue)} detail={change} />
          <Figure label="Custos registrados" value={money(total.cost)}
            detail={total.costed < total.operations ? "Cobertura incompleta de custos." : undefined} />
          <Figure label={partial ? "Lucro apurado — parcial" : "Lucro total apurado"} value={money(total.gross)} highlight
            detail={`${total.gross !== null && total.gross < BigInt(0) ? "Prejuízo. " : ""}Receita menos custos diretos das operações completas. Impostos e despesas gerais ficam fora.`} />
          <Figure label="Margem bruta apurada" value={financialPercent(total.gross, total.matchedRevenue)}
            detail="Sobre a receita das operações com custo confirmado." />
          <Figure label="Ticket médio geral" value={money(averageFinancial(total))}
            detail="Faturamento dividido pelo número de OS e saídas com receita." />
        </dl>
      </section>

      <section className="grid gap-3" aria-labelledby="financial-activities">
        <h3 id="financial-activities" className="text-base font-semibold text-foreground">Resultado por atividade</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {breakdown.map(({ item, totals }) => <ActivityResult key={item} activity={item} totals={totals} />)}
        </div>
      </section>

      <section className="grid gap-3" aria-labelledby="financial-quality">
        <h3 id="financial-quality" className="text-base font-semibold text-foreground">Qualidade dos dados financeiros</h3>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
          <Figure label="Cobertura geral de custos" value={financialPercent(BigInt(total.costed), BigInt(total.operations))}
            detail={`${count(total.costed)} de ${count(total.operations)} operações com custo confirmado.`} />
          <Figure label="Operações pendentes de custo" value={count(total.operations - total.costed)} />
          <Figure label="Operações sem receita informada" value={count(total.operations - total.priced)} />
        </dl>
        {partial && <p className="rounded-md border border-warning-line bg-warning-soft p-3 text-sm text-warning-emphasis">
          {total.costed < total.operations ? "Parte das operações ainda não possui custos registrados. " : ""}
          {total.gross === null ? "Nenhuma operação tem receita e custo confirmados para apurar o lucro."
            : "O lucro apresentado é parcial."}
        </p>}
      </section>

      {!!months.length && <Evolution rows={months.map(month => ({
        month, totals: sumFinancial(current.filter(row => row.month === month))
      }))} />}
    </section>
  );
}
