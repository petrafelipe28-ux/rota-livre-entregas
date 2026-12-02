# Transferência para a primeira saída do próximo dia de trabalho

## Objetivo

O gestor seleciona de 1 a 100 entregas **pendentes** de qualquer saída ainda planejada e não liberada (1ª, 2ª, 3ª etc.) e solicita transferência **manual** para a primeira saída do próximo dia de trabalho do **mesmo motorista**. Não há redirecionamento automático entre datas.

A primeira saída usa \`routes.departure_id IS NULL\`. Outras saídas usam \`delivery_departures\` e não são destinos desta operação.

## Prévia fictícia no aplicativo

Acesse `/demo/transferencia` para experimentar a tela do gestor sem Supabase.
A demonstração padrão `/demo?mapa=guarulhos` permanece protegida em modo de consulta; não habilite operações de escrita nesse piloto.

## Funcionamento

1. O gestor abre uma rota planejada, ainda não liberada, e seleciona as entregas.
2. Se necessário, configura a agenda semanal, folgas, feriados e trabalho extraordinário do motorista.
3. A prévia consulta a agenda no PostgreSQL e informa a próxima data, rotas elegíveis, valor financeiro projetado e capacidade.
4. O gestor escolhe a rota inicial do destino ou confirma a criação de uma nova rota inicial **somente se não houver nenhuma existente**.
5. Após revisão de motorista, entregas, data, limite e motivo, confirma.
6. O banco repete todas as validações sob o bloqueio financeiro transacional e move o lote integralmente ou reverte tudo.

## Backend

O SQL está em \`supabase/proposals/next_workday_transfer_review.sql\`, **não** em \`supabase/migrations\`, porque a reconciliação do histórico 012/013 ainda está pendente.

Novas RPCs propostas:

- \`public.get_driver_work_calendar(uuid)\`
- \`public.save_driver_work_calendar(uuid,smallint[],jsonb)\`
- \`public.preview_next_workday_transfer(uuid,integer,uuid[],uuid)\`
- \`public.transfer_deliveries_next_workday(uuid,integer,uuid[],uuid,integer,boolean,text)\`

Todas as operações são exclusivas de gestor autenticado e ativo. Os registros de agenda estão no esquema privado e não têm permissões de acesso direto para \`authenticated\` ou \`anon\`.

Para escrita financeira, a operação usa o mesmo bloqueio de transação das migrations 012/013; reaproveita seus triggers, os saldos por motorista/data/saída, o cálculo por NF-e válida e as versões da origem e do destino. A confirmação rejeita saídas liberadas, iniciadas ou concluídas, inclusive a saída inicial do destino em outras rotas.

São preservados os UUIDs, notas, valores, endereços e outros dados da entrega. A data prevista (`scheduled_date`) é atualizada para a data de destino e o valor anterior permanece nos eventos de auditoria. A auditoria registra gestor, motivo, data, rotas e identificador da operação, em eventos de saída e entrada.

## Verificações automatizadas

- Calendário TypeScript: dias da semana, feriados, extraordinários e ausência de escala.
- Demonstração: seleção e transferência de três entregas, identidade dos registros, eventos e autorização.
- SQL simulado em PGlite: capacidade, deduplicação e rollback.
- SQL financeiro real: fixture imutável do v2 com SHA-256 \`c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9\`.
- PostgreSQL 17 descartável: teste com duas sessões concorrentes, bloqueio por limite, rollback, transferência de três entregas e seis eventos.
- PostgreSQL 17 descartável: transferência adicional de entrega da **2ª saída de hoje para a 1ª saída do próximo dia de trabalho**, com data prevista e auditoria preservadas.

**Atenção:** o instalador v2 real possui pré-verificações específicas para o catálogo de produção. Nos testes descartáveis sobre a branch HML mais antiga, utiliza-se somente o corpo SQL financeiro extraído da cópia verificada; **não são alterados, removidos nem executados novamente os pré-requisitos em produção**. O teste de integração não deve ser confundido com autorização de instalação.

## Critérios pendentes antes de publicação

1. Comparar a branch com os arquivos locais 012/013 e \`next_workday_calendar_draft.sql\`, que não estão incorporados ao GitHub.
2. Reconciliar o histórico de migrations do Supabase, sem reaplicar o v2.
3. Fazer backup recuperável e revisão da nova migration com numeração formal.
4. Verificar o catálogo real com consultas de leitura, fazer homologação em projeto separado e testar a interface com sessão real de gestor.
5. Autorizar expressamente a publicação e validar a versão hospedada após deploy.

**Não executar o SQL deste diretório diretamente em produção sem concluir os critérios acima.**
