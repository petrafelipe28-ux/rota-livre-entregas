# CEP + Motorista: preparação de homologação

O arquivo `supabase/proposals/cep_driver_resumable.sql` é um candidato **para banco isolado de homologação**. Ele sinaliza conflitos com a cobertura existente, mas ainda não foi testado com autenticação Supabase real nem em fluxo de navegador ponta a ponta. Não execute no banco de produção e não ative a opção de lotes em produção.

O projeto Supabase conectado não possui branch de desenvolvimento. Crie ou escolha um projeto de homologação isolado, verificando os custos antes de criá-lo, e confirme que tem perfis e funções compatíveis com o sistema. Não use dados fictícios em produção.

## Ordem de execução manual em homologação

1. Confirme no painel do Supabase o identificador do projeto isolado. Verifique custo, políticas de acesso e backup restaurável; não use a URL nem as credenciais do projeto operacional na Preview.
2. No SQL Editor desse projeto, execute integralmente `scripts/cep-driver-preflight-readonly.sql`. Confirme a presença dos objetos operacionais existentes, a ausência dos novos objetos CEP e da função renomeada, as assinaturas, os bloqueios e as políticas. Compare as definições com o catálogo operacional sem copiar dados pessoais para o repositório. A existência dos objetos, por si só, não comprova equivalência.
3. Apenas depois de reconciliar o catálogo e testar um backup restaurado, execute **uma vez**, integralmente, `supabase/migrations/20261202200343_cep_driver_resumable.sql`. O arquivo já contém `BEGIN` e `COMMIT`. Não execute junto a cópia em `supabase/proposals/`.
4. Execute `scripts/cep-driver-postflight-readonly.sql` e confira seis tabelas privadas com RLS ativo e SELECT direto negado a `anon` e `authenticated`; confira oito funções públicas com execução negada a `anon`, permitida a `authenticated`, `SECURITY DEFINER` e `search_path` vazio. Confirme ambas as funções de distribuição e a trava usada pela aprovação. Execute o Security Advisor e investigue os resultados.
5. Configure apenas a Preview para usar o projeto isolado e habilite `NEXT_PUBLIC_CEP_DRIVER_BATCHES=1`; faça novo build. Em contas de gestor e motorista do ambiente isolado, valide importação, reconexão, histórico, edição, distribuição, mapa, financeiro e transferência. Não use contas nem dados reais de produção como fixture.
6. Se precisar desativar a influência na distribuição, revise `supabase/proposals/cep_driver_disable_distribution.sql`, confirme a função anterior e execute-o somente no ambiente autorizado. Ele preserva tabelas e dados, mas não desfaz aprovações já feitas. A restauração integral de backup requer reconciliação separada.

O SQL Editor não registra automaticamente a migration no histórico da CLI. Não execute `db push` ou repita a migration para tentar corrigir o histórico; reconcilie-o separadamente antes de qualquer automação. Esta ordem destina-se à homologação: a instalação em produção permanece condicionada à aprovação e à regularização das credenciais.

Antes de executar qualquer SQL, no SQL Editor do projeto de homologação confira o projeto selecionado e execute somente esta consulta:

```sql
SELECT current_database(),
  to_regclass('public.profiles') AS profiles,
  to_regprocedure('public.is_manager()') AS manager_check,
  to_regclass('private.cep_driver_plans') AS candidate_already_present;
```

`profiles` e `manager_check` devem existir; `candidate_already_present` deve estar vazio. Se qualquer condição não for atendida, pare e revise o catálogo: o script cria objetos novos e não deve ser repetido. Para o ensaio isolado, abra o conteúdo integral de `supabase/proposals/cep_driver_resumable.sql`, confira o destino no cabeçalho do SQL Editor e execute o conteúdo em uma única operação. O script abre e confirma sua própria transação. Ele não substitui a revisão das permissões ou do modelo de dados do ambiente real.

A migration versionada candidata é `supabase/migrations/20261202200343_cep_driver_resumable.sql`. Num banco de homologação com a base já instalada e conferida, ela é o único arquivo novo de CEP a executar; **não execute também a proposta**, que contém o mesmo SQL, nem reaplique as migrations históricas no projeto conectado. O histórico remoto e a sequência local diferem; antes de instalar, reconcilie catálogo e histórico e valide a definição efetiva da distribuição. A ordem de instalação em produção ainda não está aprovada.

Na inspeção somente leitura do projeto conectado em 03/12/2026, `private.distribution_decision(jsonb,date,uuid)` existia e o MD5 de `pg_get_functiondef(...)` era `ae8d461ae3b23a958904b49484895de1`; a função renomeada `private.distribution_decision_before_cep_driver` não existia. As tabelas legadas `public.cep_driver_import_batches` e `public.cep_driver_import_rows` tinham RLS ativo e não concediam SELECT a `anon`. O histórico do projeto informava a migration `20261202142737` da importação legada. Confirme novamente esses dados antes de qualquer mudança: essa comparação não comprova compatibilidade integral de todo o catálogo.

A função `public.approve_distribution(uuid,integer)` inspecionada usa `pg_advisory_xact_lock(20261118,5)`. A ativação e a correção de planejamentos adquirem o mesmo bloqueio antes de alterar o plano, preservando a ordem usada pela aprovação. Confirme que a função instalada continua usando esse bloqueio antes de instalar: o ensaio local verificou que a ativação aguarda uma transação que o mantém, mas não substitui a homologação autenticada em Supabase.

Quando o CEP importado corresponde à única cobertura automática elegível, a decisão registra o identificador e a linha do planejamento e mantém os dados de endereço e coordenadas já conferidos. Conflito ou cobertura ambígua exige revisão; a atribuição manual continua sujeita à conferência já existente. A alteração de um planejamento não atualiza entregas anteriormente aprovadas. Como decisões pendentes passam a carregar a referência do planejamento, lotes preparados antes da mudança devem ser recalculados e revisados antes da aprovação.

Depois, execute esta consulta de verificação somente leitura no mesmo projeto:

```sql
SELECT n.nspname, c.relname, c.relrowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='private' AND c.relname IN
  ('cep_driver_plans','cep_driver_chunks','cep_driver_plan_rows','cep_driver_plan_changes','cep_driver_active_plan','cep_driver_activation_history')
ORDER BY c.relname;

SELECT p.proname, p.prosecdef,
  has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN
  ('begin_cep_driver_plan','append_cep_driver_chunk','get_cep_driver_plan_progress',
   'find_cep_driver_plan','list_cep_driver_plans','read_cep_driver_plan','update_cep_driver_plan_row','activate_cep_driver_plan')
ORDER BY p.proname;
```

Devem aparecer seis tabelas com RLS ativo e oito funções com execução negada a `anon` e permitida a `authenticated`. As funções verificam a sessão e o perfil de gestor; as tabelas privadas não concedem acesso direto a esses papéis. Execute também o Security Advisor do Supabase e investigue qualquer alerta antes de testar a interface.

Somente na Preview ligada a esse banco isolado, configure `NEXT_PUBLIC_CEP_DRIVER_BATCHES=1` no ambiente de Preview e gere um novo build. Essa variável é incorporada ao cliente no build. Com uma conta real de gestor do ambiente de homologação, importe dados autorizados, confira a contagem confirmada, interrompa e retome a operação e consulte o histórico após encerrar e iniciar a sessão. Teste também um perfil sem permissão e duas sessões simultâneas. Sem essa variável, permanece o fluxo anterior de até 1.000 linhas.

A gravação de 1.000, 5.000, 10.000 e 50.000 linhas, a instalação das migrations, criação concorrente, reenvio concorrente, conflito e rollback foram exercitados com PostgreSQL local descartável, não com o Supabase hospedado. Não há evidência ainda de persistência autenticada na Preview, fluxo completo de navegador ou de segurança de todas as operações concorrentes. A ativação em produção depende de completar essas etapas, revisar o SQL contra o catálogo efetivo e obter a homologação solicitada.

## Backup e reversão da distribuição

Antes de qualquer instalação autorizada, confira no painel do projeto correto a disponibilidade e a data do backup ou PITR, conforme o plano contratado, e registre uma cópia externa íntegra do banco e das definições de funções e permissões. Restaure uma cópia em ambiente separado e valide sua leitura antes de considerar o backup utilizável. Não coloque senhas, chaves ou dumps no repositório. Consulte a [documentação oficial de backups](https://supabase.com/docs/guides/platform/backups).

Para interromper a influência do novo planejamento sobre a distribuição, o arquivo `supabase/proposals/cep_driver_disable_distribution.sql` restaura a delegação à função anterior sem apagar planejamentos, entregas ou dados financeiros. Sua execução requer revisão do catálogo, autorização e confirmação de que a função anterior existe. Ele não reverte automaticamente aprovações, atualizações ou importações já feitas; essas mudanças exigem reconciliação com a auditoria. Recalcule e revise lotes pendentes antes de aprovar novamente. Não restaure um backup inteiro no ambiente real sem avaliar o impacto sobre gravações posteriores.
