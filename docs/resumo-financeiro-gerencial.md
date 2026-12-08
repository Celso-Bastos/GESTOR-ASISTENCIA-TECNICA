# Resumo financeiro gerencial do Dashboard

## Base e investigação

Branch `main`, base `09f5473`, sincronizada com `origin/main` no início. O status inicial continha `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql` não rastreados. Ambos foram preservados.

Foram inspecionados a página do Dashboard, seu cálculo em `apps/web/src/lib/dashboard/metrics.ts`, as categorias de produto, os testes de Dashboard e os contratos SQL de 0006, 0017, 0027 e 0028 no repositório. O Dashboard mostrava faturamento, receitas e tickets das atividades, custos de OS e lucro das manutenções. As consultas antigas de receita carregavam até 5.000 linhas e aplicavam parte do recorte em memória. A RPC 0028 agregava apenas o lucro de manutenções. A nova seção substitui esses valores financeiros visíveis por uma fonte sem limite de linhas de operações.

## Regime, fontes e cobertura

| Medida | Definição aplicada |
| --- | --- |
| Faturamento | Preço final das OS entregues, pela data de entrega, mais valor total das saídas ativas, pela data civil de venda. Inclui receita de operações cujo custo não foi confirmado. |
| Custos registrados | Custos diretos conhecidos das operações do recorte. Inclui custo de OS entregue com o preço final em branco. |
| Lucro total apurado | Soma de receita menos custo por operação com ambos os valores conhecidos. Com pares incompletos, o painel indica parcialidade. Sem nenhum par, mostra indisponibilidade do resultado. |
| Margem bruta apurada | Resultado dos pares dividido pela receita dos próprios pares. Receita-base zero ou ausente deixa a margem indisponível. |
| Ticket médio geral | Receita dividida por OS com preço final e por registros de saída, uma vez por operação. As unidades da venda já estão refletidas no seu valor total. |
| Cobertura | Operações com custo conhecido sobre todas as operações elegíveis. A interface também informa operações com receita ausente e o número de pares completos por atividade quando houver lacunas. |

O cálculo usa valores monetários do banco em centavos exatos. Custo explicitamente registrado como zero é incluído. Um campo sem valor continua ausente. O resultado exclui impostos, despesas administrativas e compras de estoque. O custo individual de uma OS é considerado uma vez. O custo de uma venda é considerado uma vez por meio de um único movimento histórico original vinculado à saída, do mesmo produto e com quantidade correspondente. Alterações posteriores da ficha do produto não recalculam esse custo. Vendas avulsas, saídas sem registro histórico suficiente e históricos com ajustes ficam pendentes de custo. O valor histórico representa o custo registrado no estoque na operação, sem reconstrução contábil de aquisição por lote.

A receita de saídas usa as categorias existentes do catálogo, apresentadas como vendas de acessórios. O schema auditado ainda não tem categoria de venda de celulares. Não se atribuem celulares a partir de nomes ou da categoria genérica.

## Consulta e interface

A migration 0029 cria `get_dashboard_financial_summary`, uma RPC somente leitura com `SECURITY INVOKER`, autenticação, conta aprovada, associação à organização e RLS. A organização vem da sessão. A função gera agregados mensais para os períodos selecionado e anterior em um resultado JSON, fora do limite de linhas de operações retornadas pela Data API. Entregas usam a fronteira UTC−03:00 adotada pelo Dashboard. Saídas são comparadas pela data civil. O servidor apresenta indisponibilidade quando a RPC falha, sem reutilizar somas da consulta limitada. As consultas operacionais, clientes e rankings fora do resumo permanecem com seus limites preexistentes. A consulta anterior de saídas usada apenas para a comparação financeira foi removida. [Funções de banco no Supabase](https://supabase.com/docs/guides/database/functions)

Os filtros de período foram mantidos e o filtro de atividade controla toda a seção financeira. O faturamento compara períodos equivalentes quando há receita anterior positiva e ambos os períodos têm todos os valores de receita informados. A evolução mensal usa uma escala comum, valores textuais, sinal negativo e rótulo de parcialidade. O layout usa os tokens do projeto, grades fluidas, valores sem quebra e controles nativos de formulário. Os módulos operacionais, vendas, estoque, clientes e garantias mantêm suas rotas.

## Alterações e verificações

- `dashboard/page.tsx` integra o novo resumo e o filtro. `dashboard/financial-summary.tsx` apresenta o resultado geral, as atividades, a cobertura e a evolução.
- `lib/dashboard/financial-summary.ts` valida a resposta, consolida centavos e calcula margem e ticket. `lib/dashboard/metrics.ts` chama a nova RPC. O parser do card substituído saiu do código web. A migration 0028 e a RPC anterior permanecem disponíveis.
- `supabase/migrations/0029_dashboard_financial_summary.sql` contém a nova função. `apps/web/tests/fase-14a.test.cjs` e `supabase/tests/digital-warranty.test.cjs` cobrem a renderização, o filtro, centavos, cobertura, mais de 5.000 OS, fronteira civil, duas organizações, histórico de vendas, quantidade, alteração de custo atual e custo zero.
- Validação local com **188 testes web e 91 SQL**, lint, verificação de tipos, build de produção e `git diff --check`. O Edge verificou o componente e o CSS compilado com registros fictícios em 360, 390, 768, 1366 e 1920 px nos dois temas, sem rolagem horizontal ou quebra nos valores testados.
- O diff final contém a migration, o resumo, a integração, regressões e este relatório. A árvore mantém os dois itens preexistentes. A migration segue local e é pré-requisito de publicação do web. Nenhum dado real foi modificado.

## Homologação

1. Em uma organização de teste, entregue uma OS a R$ 180,00 com custo de R$ 65,00. Venda duas unidades de um produto com custo de R$ 40,00 cada e receita total de R$ 120,00. Confira lucro bruto de R$ 155,00.
2. Registre uma venda avulsa de R$ 200,00. Confira faturamento de R$ 500,00, lucro parcial de R$ 155,00, margem de 51,7% e cobertura de duas entre três operações.
3. Alterne as opções de atividade e período. Confira a atualização de todos os indicadores, a evolução e a mensagem quando faltar base anterior.
4. Teste uma OS com prejuízo, custo confirmado de zero, ausência de preço final e venda editada com ajuste de estoque.
5. Confira o layout no celular autenticado, o foco pelo teclado e a segregação com uma segunda organização de teste. A homologação autenticada e a inspeção do plano com volumetria real seguem pendentes. O teste de mais de 5.000 operações foi executado no PostgreSQL descartável.
