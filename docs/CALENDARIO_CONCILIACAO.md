# Conciliação do calendário local com a transferência do próximo dia

**Status:** documentação de reconciliação e testes; **não execute o rascunho local no Supabase**.

## Origem do trabalho

O projeto local possui um rascunho parcial chamado
supabase/proposals/next_workday_calendar_draft.sql, com:
- private.driver_work_calendars (dias habituais, versão e responsável);
- private.driver_work_calendar_days (folga, feriado, trabalho extraordinário);
- private.next_driver_workday(uuid,date).

O rascunho não foi instalado, conforme informado pelo proprietário, e **não**
inclui prévia, capacidade financeira ou transferência de entregas. A função
publicada nesse rascunho declara day_value e kind_value, mas usa a variável
offset_days sem declará-la; o trecho não pode ser aplicado como está.

## Decisão da integração

**O SQL canônico é supabase/proposals/next_workday_transfer_review.sql.**

NÃO instalar os dois esquemas, pois são modelos concorrentes para a mesma agenda.

| Rascunho local (não instalar) | Proposta integrada (canônica) |
|---|---|
| driver_work_calendars | driver_work_schedules |
| driver_work_calendar_days | driver_work_exceptions |
| weekdays: PostgreSQL extract(dow), domingo=0 | iso_weekdays: PostgreSQL extract(isodow), segunda=1, domingo=7 |
| kind=off | kind=off, is_working=false e motivo da folga |
| kind=holiday | kind=holiday, is_working=false e motivo do feriado |
| kind=working | kind=working, is_working=true e motivo do plantão |
| Sem RPC de edição para o gestor | get_driver_work_calendar e save_driver_work_calendar com validações e auditoria |
| version com concorrência apenas esboçada | version iniciando em 1, incrementada a cada gravação, com verificação otimista da versão recebida no modal do gestor |
| updated_by por dia | updated_by e updated_at por exceção, além de evento de auditoria da agenda |
| Agenda somente | Agenda, prévia financeira e transferência atômica |

Para uma eventual importação **futura**, a transformação de dias da semana
é CASE WHEN dia_legado=0 THEN 7 ELSE dia_legado END. Essa transformação
é documentação, **não** é um comando para rodar no banco real.

A RPC de gravação aceita um quarto argumento opcional p_expected_version.
O modal do gestor sempre envia a versão lida; se outro gestor alterar a agenda,
a gravação desatualizada falha com erro 40001 e exige recarregar. Os clientes
históricos de três argumentos continuam aceitos para compatibilidade; a
publicação deve revisar se algum cliente antigo ainda grava sem versão.

O SQL canônico bloqueia a execução se encontrar driver_work_calendars
ou driver_work_calendar_days. Se isso ocorrer, é necessário verificar
primeiro se há dados reais e decidir uma migração de dados separada.

## Preservação das proteções financeiras 013

O SQL 202611250013_departure_financial_guards.sql compartilhado pelo
proprietário está incorporado à cópia aprovada de teste
tests/fixtures/012_013_v2_test_only.sql, com SHA-256 integral conhecido:

c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9

A proposta exige **a presença** de
private.lock_departure_financial_write() e
private.guard_invoice_edit_capacity(): se não estiverem instaladas,
a nova migration proposta falhará explicitamente.

A operação da transferência usa o mesmo advisory lock financeiro,
valida o lote inteiro, deixa os triggers 012/013 ativos e faz rollback
se qualquer entrega violar o limite.

**Não reaplicar 012/013. Não reexecutar a candidata financeira v2.**
O arquivo de fixture existe apenas para testes com banco descartável.

## Verificações antes da publicação

1. Executar somente as consultas de leitura contidas em
   supabase/proposals/next_workday_catalog_readonly.sql no projeto
   autorizado, para verificar os objetos reais.
2. Confirmar que o rascunho de agenda não foi executado e que 012/013
   já existem, além de verificar backups, permissões e histórico de migrations.
3. Revisar a proposta integrada e numerar **uma** migration nova,
   sem sobrescrever objetos já existentes.
4. Executar a migration em homologação equivalente à produção,
   com acesso real de gestor, incluindo testes financeiros e de concorrência.
5. Somente depois de autorização explícita, planejar instalação e deploy.

A demonstração fictícia fica em /demo/transferencia.
A URL do piloto Guarulhos segue em modo de consulta.
