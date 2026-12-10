# Atividades recentes no Dashboard

## Base e implementação

Branch `main`, HEAD inicial `d7086e0`, sincronizada com `origin/main`. A árvore já tinha `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql` não rastreados, que permanecem preservados.

Foram conferidos o Dashboard, as métricas, as consultas e rotas de Manutenções e Saídas, as regras de sessão e organização, as tabelas e políticas existentes e os componentes de status, categoria, data e moeda. O novo bloco aparece após o Resumo Financeiro, com duas colunas no desktop e uma no celular.

- `lib/dashboard/recent-activity.ts` consulta `maintenance_orders` e `product_outflows` no servidor. Cada consulta retorna até cinco linhas, ordenadas por `created_at DESC NULLS LAST` e `id DESC` para empates, sem depender dos filtros financeiros. As consultas usam a organização autorizada, exclusão lógica e colunas essenciais. Os relacionamentos são consultados no mesmo pedido, com escopo explícito da organização. Clientes excluídos não são exibidos. [Junções no Supabase](https://supabase.com/docs/guides/database/joins-and-nesting)
- `dashboard/recent-activity.tsx` apresenta status atual, aparelho, cliente e criação da OS no horário de São Paulo. Em Saídas, mostra modelo, categoria, quantidade, valor e data civil. Os rótulos de Celulares e dos status usam os componentes existentes.
- `dashboard/page.tsx` monta o bloco. Cada painel carrega por uma fronteira de Suspense independente, distingue ausência de resultados de falha e usa links de foco visível. As rotas de destino preservam suas próprias verificações. O projeto tem edição de saída e detalhe de OS, que são os destinos dos itens.

As consultas fazem somente leitura e retornam, juntas, até dez operações ao Dashboard. Os índices e políticas existentes foram mantidos. A adequação do plano de consulta com volume real não foi medida. Esta entrega dispensou migration.

## Validação e estado

Os testes adicionados em `apps/web/tests/fase-14a.test.cjs` verificam o contrato das consultas, limite, desempate, escopo, erro independente, carregamento, rotas, data civil, venda de celular e estado sem cliente. Passaram 197 testes web, 91 testes SQL de regressão, lint, typecheck, build e verificação do diff. O Edge foi usado com renderização de servidor e dados fictícios em 360, 390 e 1366 px nos temas claro e escuro, conferindo colunas, links focalizáveis, largura e valor sem quebra. Os testes de contrato usam cliente de banco simulado. A homologação autenticada em duas organizações segue pendente.

O diff final inclui duas unidades novas, a integração na página, os testes e este relatório. A entrega permanece local.

## Homologação

1. Em ambiente de teste, cadastre uma OS normal, uma rápida sem cliente e uma saída de celular. Confira campos, rótulos e links.
2. Use mais de cinco registros por módulo. Cadastre hoje uma saída com data comercial anterior. Verifique que a posição usa a criação e o texto mostra a data da venda.
3. Exclua logicamente um registro de teste e confira que sai da seção. Valide a segregação usando duas organizações.
4. Altere o período financeiro e confira que a lista continua mostrando os últimos cadastros. Verifique estados vazios e links de listagem completa.
5. Confira o empilhamento no telefone, os dois temas e a navegação por Tab e Enter.
