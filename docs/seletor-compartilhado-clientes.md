# Seletor compartilhado de clientes

## Base do trabalho

Implementação local na branch `main`, HEAD inicial `9f51763`, sincronizada com `origin/main` no início. O status inicial continha dois itens não rastreados, `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql`. Ambos foram preservados.

Foram examinados os formulários e ações de Clientes, Manutenções e Saídas, incluindo criação, edição e manutenção rápida. A investigação abrangeu os seletores anteriores, a abertura de OS, o painel lateral de produto de Saídas, as consultas de autenticação e organização, os schemas, a normalização de telefone e as migrations 0001, 0002, 0009, 0016 e 0027 usadas pelos fluxos.

## Diagnóstico e arquitetura

| Fluxo | Comportamento anterior | Entrega |
| --- | --- | --- |
| Manutenção normal | O seletor filtrava uma lista pré-carregada no navegador. O cadastro inline ocorria junto com a gravação da OS. | Busca paginada no servidor e cadastro rápido independente. A OS recebe o identificador selecionado pelo campo existente. |
| Manutenção rápida | A RPC cria um registro técnico exclusivo quando o atendimento não informa cliente. Quando há telefone identificado, aplica as regras existentes de reaproveitamento. | O fluxo de balcão mantém seu caminho separado, sem novas etapas obrigatórias. |
| Edição de OS | Os campos atuais editam o cadastro já vinculado. A operação tem escritas em mais de uma etapa. | O cliente continua visível e o vínculo é preservado. Uma futura troca de vínculo precisa tratar a propriedade do aparelho, histórico e consistência transacional. |
| Criação e edição de saída | Um select pré-carregado oferecia vínculo opcional. | O seletor compartilhado pesquisa, cadastra, troca e remove vínculo. Na edição, a seleção parte do cliente ativo vinculado. |
| Clientes | Cadastro completo em `/clientes/novo` com telefone opcional, consentimento e campos adicionais. | O cadastro completo e o rápido usam a mesma persistência, schema e normalização. O completo mantém o redirecionamento. |

As listas limitadas podiam dificultar a descoberta de um cadastro antigo, sobretudo em bases maiores. O cadastro inline permitia criar outro registro quando a identidade era desconhecida, em especial sem telefone. Esses são caminhos que favoreciam duplicidade acidental. A frequência em dados históricos não foi medida.

## Busca, cadastro e isolamento

- O `CustomerPicker` usa ações de Clientes e devolve ID, nome e telefone. O banco filtra os registros ativos da organização da sessão, ordena por nome e ID e retorna 20 resultados por página. A linha adicional indica continuação. A busca abrange toda a base antes da paginação.
- Nome usa comparação parcial e insensível a maiúsculas via `ILIKE`. A diferença de acentos permanece conforme a colação existente. Telefone usa o mesmo normalizador brasileiro do cadastro e busca por trechos com ao menos três dígitos.
- A espera de 300 ms reduz chamadas. Resultados obsoletos são descartados. Espera, ausência de resultados e falhas de consulta têm estados próprios.
- O mesmo serviço salva o cadastro completo e o rápido. O painel pede nome, telefone opcional e o consentimento explícito de WhatsApp. A origem é `manual`. O timestamp de consentimento só é preenchido quando a opção é marcada.
- Nomes semelhantes aparecem como sugestões e permitem continuar o cadastro. Para telefone ativo duplicado, o servidor devolve o cadastro ativo autorizado para seleção. Se duas tentativas disputarem o mesmo telefone, o índice existente decide e o tratamento do código PostgreSQL `23505` consulta a ocorrência novamente com a organização e o estado ativo.
- Clientes arquivados ficam fora das consultas do seletor. O cadastro rápido segue a política do cadastro completo e não reativa registros. A política existente da RPC de Manutenção Rápida segue no fluxo próprio.
- O servidor deriva a organização da sessão e usa o cliente de Supabase sujeito a RLS. A ação de Saída valida cliente ativo da organização antes da gravação e a RPC de Manutenção valida o vínculo. Nenhuma mudança de schema ou migration foi necessária.
- O mesmo ID pode ser usado por várias OS e vendas. Não houve mesclagem, exclusão ou alteração de vínculos históricos. O histórico existente continua sendo consultado nos recursos atuais.

## Interface e integridade do formulário

O cadastro abre em um `dialog` nativo, lateral em desktop e de tela inteira em larguras pequenas. O formulário do painel tem sua própria árvore DOM. O campo de pesquisa fica sem associação com o formulário principal, evitando que Enter grave uma saída ou OS. O usuário pode percorrer os botões por teclado. O painel recebe foco ao abrir, devolve o foco ao cancelar e direciona o foco ao resumo após a escolha. Estados de consulta e erros são anunciados.

A ação rápida só grava Cliente. Fechar o diálogo preserva a seleção anterior e os campos da operação. Um cadastro confirmado é selecionado automaticamente. A gravação da venda ou OS continua sendo uma ação separada. O painel bloqueia cliques repetidos de gravação e escolhas manuais enquanto salva. Ao alterar o telefone ou iniciar novo envio, o painel descarta a sugestão de duplicidade anterior. O teste de regressão mantém a resposta pendente e confirma que somente o cadastro retornado é selecionado. O cadastro retorna o ID gravado diretamente, sem navegar ou invalidar o formulário principal.

## Arquivos e diff

- `apps/web/src/components/customer-picker.tsx` contém a interface compartilhada, a busca com debounce e o painel de cadastro.
- `apps/web/src/app/(dashboard)/clientes/actions.ts` contém a busca paginada, a consulta de seleção inicial e a persistência compartilhada.
- `apps/web/src/app/(dashboard)/manutencoes/` integra a criação, remove o seletor local e retira a consulta antiga de opções. `apps/web/src/lib/maintenance/types.ts` retira o tipo usado apenas pela consulta anterior.
- `apps/web/src/app/(dashboard)/saidas/` integra as páginas de criação e edição, adapta o formulário e retira a consulta antiga de opções.
- `apps/web/tests/customer-details.test.cjs`, `apps/web/tests/inventory.test.cjs` e `supabase/tests/maintenance-intake.test.cjs` cobrem as ações, a interface e a persistência.
- O status final permanece na `main`, com as alterações locais acima, este relatório e os dois itens preexistentes não rastreados. A entrega está pendente de homologação e publicação.

## Validação

| Verificação | Resultado |
| --- | --- |
| Testes web | 187 passaram. Cobrem normalização, escopo, página posterior, conflito de criação, consentimento, respostas obsoletas, troca e remoção e validação do cliente na gravação da venda. |
| Testes SQL em PGlite | 90 passaram. O novo caso confirmou unicidade por organização, cliente arquivado fora da pesquisa, RLS e dez OS usando o mesmo cliente. As regressões existentes cobrem manutenção rápida, histórico e mudanças de estoque. |
| Edge em largura mobile | O componente real e o CSS compilado foram exercitados com ações simuladas. Passaram abertura, foco inicial, cancelamento com devolução do foco, ausência de rolagem horizontal, seleção após cadastro e preservação do preço. O teste também confirmou que o painel não submeteu o formulário principal. |
| Lint, TypeScript, build e diff | Passaram. O comando `dev:low-memory` permanece disponível. |

A concorrência foi verificada pela restrição no PostgreSQL descartável e pela simulação de conflito na ação. A homologação em duas sessões simultâneas, em uma sessão autenticada de teste e em aparelho físico segue pendente. Cadastros sem telefone podem ter nomes iguais. Uma resposta de rede perdida após a gravação de um cadastro sem telefone exige pesquisar o nome antes de repetir. Busca sem acentos e consolidação histórica ficam para uma etapa própria. O risco de escrita parcial da edição de OS continua restrito ao fluxo preexistente de edição.

## Roteiro de homologação

Use registros fictícios em ambiente de teste.

1. Cadastre João Silva em Clientes. Crie duas OS selecionando o mesmo cadastro por nome. Repita até dez e confira o histórico do cliente.
2. Comece outra OS, preencha aparelho, defeito e preço, abra o painel e cadastre um cliente. Confira a seleção automática e os campos preenchidos. Confirme a OS separadamente.
3. Repita o cadastro pelo painel de Saídas com produto, quantidade, preço, data e observações preenchidos. Confira que estoque e venda só mudam após confirmar a saída.
4. Faça uma venda sem cliente. Depois, teste a edição de uma venda, trocando e removendo o cliente.
5. Crie uma manutenção rápida sem nome e sem telefone. Abra a edição de uma OS normal e confirme que o cliente original segue visível.
6. Envie um telefone já cadastrado com outra formatação. Selecione a ocorrência. Cadastre um homônimo com telefone diferente e confirme ambos os resultados.
7. Cancele o painel com uma seleção anterior. Confira que a seleção e os dados preenchidos permanecem. Teste Escape, Tab, Enter na pesquisa e retorno do foco.
8. Pesquise clientes de outra organização com uma conta de teste. Tente associar um ID externo e verifique que a gravação é recusada.
9. Repita no celular, confira teclado, rolagem e estados de busca, e consulte o histórico disponível no cadastro.


## Validação específica da nova manutenção

A inspeção desta etapa começou na `main`, HEAD `7ef4e0b`, sincronizada com `origin/main`. O status inicial continha `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql` não rastreados. O deploy de produção de `7ef4e0b` já havia sido confirmado como `READY`. [Deploy anterior na Vercel](https://vercel.com/celso-s-projects4/gestor-asistencia-tecnica-web/4cvKbAmcQWHCSJcYysttgrTje14P)

O seletor e o cadastro rápido já são os mesmos em Vendas e na nova manutenção. `/manutencoes/nova` renderiza `MaintenanceForm` em modo de criação, que monta `CustomerPicker` obrigatório. O formulário de vendas monta o mesmo componente com cliente opcional. Ambos usam a mesma ação de cadastro, as mesmas verificações de telefone e organização e o mesmo opt-in explícito de WhatsApp. A OS envia o `customer_id` confirmado à RPC existente quando o operador salva a manutenção. O fluxo rápido e a edição seguem conforme descrito acima, pois integram contratos diferentes da criação normal.

A etapa acrescentou uma regressão em `apps/web/tests/fase-14a.test.cjs`. Ela renderiza a rota da nova manutenção, confirma que o botão **Novo cliente** é independente do envio da OS e verifica a ação de confirmação, incluindo cliente, organização, aparelho, defeito, estimativa, custo, garantia adicional e observações. As únicas alterações desta etapa são esse teste e este complemento. Não há componente ou migration adicional.

No Edge em largura móvel, um teste sintético renderizou o formulário real de Manutenção com o seletor real e simulou as ações externas. Confirmou foco ao abrir e cancelar, ausência de rolagem horizontal, retenção dos campos após cancelamento, erro de cadastro com o painel aberto, seleção automática após sucesso e envio da OS somente pela confirmação normal. A garantia foi conferida nos campos de garantia adicional e o valor final pertence ao formulário de edição. A suíte terminou com **188 testes web e 90 testes SQL em PGlite**. O caso SQL de dez OS com o mesmo cliente foi reexecutado. Lint, tipos, build e verificação do diff passaram.

O status final mantém as duas alterações desta etapa e os itens não rastreados preexistentes. A homologação autenticada em dispositivo físico e o ensaio em duas sessões simultâneas seguem pendentes. Os riscos residuais registrados acima continuam aplicáveis. Para homologar, siga o roteiro existente, incluindo cadastro/cancelamento com aparelho e defeito preenchidos, três OS para o mesmo cliente, regressão em Vendas, smartphone e tentativa de vínculo entre organizações.


## Cadastro compartilhado na Manutenção Rápida

Na base `c9f4db8`, a rota `/manutencoes/rapida` passou a usar o mesmo seletor e painel de Vendas e da criação normal de OS. O operador pode selecionar um cadastro ou criar um novo sem sair da tela. A seleção vincula a OS pelo ID confirmado e guarda temporariamente os dados avulsos digitados, disponíveis de novo ao remover a seleção. Com o cadastro selecionado, a ação ignora campos avulsos, inclusive endereço, e preserva o cadastro do cliente.

O caminho legado de nome, telefone, endereço e atendimento sem identificação permanece disponível quando o operador segue sem seleção. A RPC atual valida que o cliente está ativo e pertence à organização autorizada. A consulta de endereço do fluxo avulso mantém suas regras. A atualização dispensa migration.

Para homologar, preencha aparelho e defeito, cadastre um cliente pelo painel e confira o vínculo ao salvar a OS. Repita usando um cliente existente. Remova a seleção para conferir os dados avulsos e salve um atendimento sem identificar o cliente. Confira no celular e verifique que vendas e a criação normal continuam usando o mesmo painel.
