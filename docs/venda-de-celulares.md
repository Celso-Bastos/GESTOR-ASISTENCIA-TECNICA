# Venda de celulares

## Base e decisão

Branch `main`, base inicial `8ebd0f3`, sincronizada com `origin/main`. A árvore já continha `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql` não rastreados. Esses itens foram preservados.

Foram inspecionados cadastro e busca lateral de modelos, criação, edição e cancelamento de saídas, seletor de clientes, validações monetárias, estoque, reposição, relatório mensal e Resumo Financeiro. No banco, a implementação parte das categorias de 0008, do estoque de 0017, das permissões de administração de 0019, da reposição de 0021–0023 e da agregação financeira de 0029.

## Operação

- **Celulares** é uma categoria do catálogo compartilhado. O preço sugerido continua editável. É possível cadastrar o modelo durante a venda com o mesmo painel de produtos. IMEI, série e fornecedor seguem opcionais para o fluxo.
- Cada saída lança **um aparelho**, permitindo custo diferente por unidade. O custo por aparelho fica na saída, em decimal. Vazio permanece ausente e zero informado é preservado. A margem e o resultado usam o custo da venda, independentemente de alterações no cadastro do modelo.
- Um modelo controlado baixa estoque por transação e não pode ser vendido com saldo insuficiente. Em novos lançamentos, digitar o nome de um modelo controlado ativo não oferece caminho alternativo sem baixa. Vendas avulsas anteriores preservam sua identidade e continuam editáveis e canceláveis se um modelo homônimo for cadastrado posteriormente. Um modelo sem controle ou uma venda avulsa independente fica no histórico financeiro sem movimento de estoque.
- O saldo é verificado sob bloqueio da linha do modelo. A RPC de registro usa uma chave de tentativa e serializa reenvios. Mesmo ator, organização, chave e dados reaproveitam a venda. Alterar os dados com a mesma chave já concluída é recusado.
- A edição mantém categoria, modelo e modo de estoque da venda. Alterações de preço e custo não geram nova baixa. O cancelamento lógico reaproveita a compensação de estoque existente. A categoria Celulares também é imutável nos modelos existentes para preservar o histórico.
- A escolha de reposição é desativada por padrão. A administração pode ativá-la por modelo com estoque controlado. A interface e a RPC de recebimento aplicam o mesmo critério. A chave de estoque fica protegida após existir saldo ou venda vinculada.
- Cliente continua opcional e usa o seletor compartilhado. A data de venda permanece civil. A listagem mostra modo de estoque, custo e resultado por venda.
- O Resumo Financeiro separa celulares de acessórios, sem dupla contagem e sem o limite de 5.000 operações do painel legado. A receita com custo desconhecido participa do faturamento. No relatório mensal de reposição, as saídas são paginadas e celulares exigem modelo ativo com reposição habilitada. A listagem de Saídas continua com o limite preexistente de 500 linhas por recorte. Os totais financeiros vêm do Dashboard agregado.

## Arquivos e publicação

- `supabase/migrations/0030_phone_sales.sql` contém campos, constraints, regra transacional, RPC, integração de recebimento e classificação financeira. A RPC usa `SECURITY INVOKER`, organização da sessão, conta aprovada e RLS. O gatilho privilegiado de estoque já existente mantém suas validações de vínculo e organiza a baixa.
- `apps/web/src/app/(dashboard)/saidas/` integra formulários, catálogo, ações, filtros e histórico. `apps/web/src/app/(dashboard)/estoque/` integra a disponibilidade e a reposição. `apps/web/src/lib/` concentra categorias, validações, critério de reposição e Dashboard.
- `apps/web/tests/inventory.test.cjs` e `supabase/tests/digital-warranty.test.cjs` cobrem a entrega. A árvore final inclui esses arquivos, o código e o relatório, além dos dois itens preexistentes.
- A migration deve preceder a publicação do web. Conferir as definições hospedadas de preparação de saída, recebimento e agregação antes de autorizar a operação. Esta etapa não alterou o Supabase hospedado e segue sem commit, push ou deploy.

## Validação e limites

Passaram 192 testes web e 91 SQL, lint, typecheck, build e a verificação do diff. A regressão SQL cobriu baixa, indisponibilidade após consumir a última unidade, reenvio, custo desconhecido e zero, segregação de celulares, edição sem nova baixa, cancelamento, exclusão da reposição e recebimento quando habilitado. A regressão web cobriu dinheiro exato, chamada da RPC, quantidade, formulário e critérios de reposição. O Edge conferiu a renderização estática do formulário em 360, 390 e 1366 px sem rolagem horizontal.

A concorrência com duas conexões reais e a homologação autenticada continuam pendentes. O ensaio local verificou a recusa após consumir a última unidade e a idempotência no banco descartável. A chave da venda cobre reenvios da mesma tentativa. Reabrir a tela inicia uma tentativa nova. Se uma resposta se perder e a tela for fechada, consulte a listagem antes de criar outra venda.

## Homologação

1. Em ambiente de teste, venda um celular avulso por R$ 1.200,00 com custo de R$ 850,00. Confira resultado de R$ 350,00 e ausência de movimento.
2. Cadastre um modelo controlado com uma unidade. Confirme uma venda em uma sessão e tente consumir a mesma unidade em outra. Confira uma baixa e a recusa por falta de saldo.
3. Cadastre duas vendas com custos diferentes, incluindo zero informado e custo em branco em testes separados. Altere o custo sugerido do modelo e confira o histórico e o Dashboard.
4. Edite somente preço ou custo, confira que o saldo não muda e cancele a venda controlada, verificando a devolução.
5. Teste o mesmo modelo com reposição desativada e depois habilitada. Confira a lista, o relatório mensal e a conferência de recebimento.
6. Repita em celular e com cliente existente, cliente recém-cadastrado e venda sem cliente. Confira data, saldo, categorias de acessórios e filtros do Dashboard.
