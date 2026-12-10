# Emissão da garantia digital com prazo adicional opcional

## Base e alteração

Na `main`, HEAD inicial `205a66d`, o status local já mostrava `docs/auditorias/` e `supabase/diagnostics/0020_production_security_check.sql` não rastreados. Esses itens foram preservados.

A exigência de preencher o prazo aparecia na interface, na Server Action e na função SQL da migration 0026. O formulário de emissão agora aparece para uma OS elegível quando a consulta de histórico funciona. A ação aceita o par nulo, zero com unidade válida ou prazo positivo dentro do limite. A migration 0031 substitui apenas a função de preparação, mantendo versão 2, privilégios, bloqueio da OS, autorização, igualdade integral do snapshot e revogação das solicitações anteriores ainda sem assinatura. A constraint da OS continua ativa. [Funções de banco no Supabase](https://supabase.com/docs/guides/database/functions)

| Prazo na OS | Novo termo |
| --- | --- |
| Vazio | Informa que não consta prazo contratual adicional. |
| Zero | Informa que não foi oferecida garantia contratual adicional. |
| Positivo | Apresenta a quantidade e a unidade registradas. |

O conteúdo sobre garantia legal continua no termo. A redação nova merece revisão jurídica antes de ser adotada como texto definitivo. Nenhum documento assinado foi regravado. Os links vigentes de versão 2 com prazo nulo continuam aguardando assinatura quando o prazo permanece nulo. Mudanças no prazo continuam invalidando o snapshot para assinatura. O histórico sinaliza versões anteriores e preserva o estado dos documentos já assinados.

## Arquivos e validação

- `digital-warranty-actions.ts`, `digital-warranty.ts` e `digital-warranty-queries.ts` tratam preparação, redação e versão no histórico.
- `digital-warranty-admin.tsx` e `additional-warranty-fields.tsx` tratam emissão, estados e mensagem de orientação.
- `supabase/migrations/0031_optional_additional_warranty.sql` altera a função de preparação.
- A rota pública `api/garantia-digital/route.ts` abre termos de versão 2 com prazo nulo, valida o par e preserva a comparação do snapshot. O teste local exerce abrir, assinar e recuperar a cópia pela rota, com chamadas externas simuladas.
- Os testes de Garantia Digital web e SQL abrangem emissão, assinatura sem prazo, estados de histórico, PDF determinístico, prazo alterado, prazo inválido e preservação dos registros assinados.

Passaram 194 testes web, 91 SQL em banco descartável, lint, typecheck, build e git diff --check.

O diff final inclui os arquivos acima e este relatório, além dos itens locais preexistentes. A migration deve ser aplicada antes de ativar a versão web que permite emissão com prazo vazio. A guarda anterior do web permanece durante a transição. Nenhuma alteração foi aplicada no Supabase hospedado.

## Roteiro de homologação

1. Em ambiente de teste, abra uma OS elegível, deixe o prazo em branco, gere o link, assine e baixe o PDF.
2. Confira que o PDF informa a ausência de prazo registrado e preserva a garantia legal.
3. Repita com zero meses, três meses e 30 dias. Confira a redação de cada caso.
4. Emita um link sem prazo. Confira o estado aguardando assinatura. Altere o prazo para três meses antes de tentar assinar. Confira que a assinatura é recusada e que preparar um novo link revoga o anterior.
5. Confira um documento assinado anteriormente e as ações de download, revogação, copiar link e envio manual.

A homologação autenticada, a conferência visual do PDF e o teste com Storage hospedado seguem pendentes.
