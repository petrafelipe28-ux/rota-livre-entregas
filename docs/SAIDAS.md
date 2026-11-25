# Entregas e saídas do motorista

Em **Minhas entregas**, os cartões são agrupados por motorista, data e saída. A primeira saída é a etapa inicial de cada dia. Uma saída posterior fica em **Próximas saídas** até o início de uma das suas rotas. As rotas de uma saída continuam separadas para executar suas sequências e consultar o mapa.

Cada cartão mostra o número permanente da rota de origem, atribuído à rota original e mantido quando a entrega muda de saída. Use **Ver mapa** no topo de **Minhas entregas** para abrir o planejador existente. O seletor do mapa alterna entre as saídas. Cada saída apresenta todas as entregas autorizadas na mesma numeração dos cartões, mesmo quando pertencem a rotas diferentes. Pedidos sem coordenadas conferidas ficam na lista de paradas e podem ser selecionados para abrir os detalhes. Ao retornar, a tela conserva a aba, os filtros, a quantidade carregada e a posição da rolagem.

Antes de usar **Organizar entregas**, limpe a busca e os filtros de data e status. A edição carrega a saída inteira, mesmo quando o painel exibe apenas os primeiros 24 cartões. Arraste os cartões ou use **Subir** e **Descer**, depois salve ou cancele. As posições das rotas retidas, iniciadas ou com entregas já tratadas ficam fixas. O banco confere todos os pedidos e as versões das rotas antes de gravar a ordem, e a sequência individual de cada rota passa a refletir a ordem da saída.

O botão **Próxima saída** move uma entrega pendente de uma rota planejada, inclusive após a liberação e antes do início. O motorista pode mover suas próprias entregas elegíveis e o gestor pode mover as de qualquer motorista em **Saída dos motoristas**. Preencha o motivo se desejar e confirme para transferir a entrega imediatamente para a saída seguinte. O sistema cria a saída se necessário, preserva o registro da entrega e salva o responsável pela mudança, a data e hora, o motivo e as duas saídas no histórico.

**Liberar saída** libera todas as rotas daquela etapa para o motorista. O gestor continua responsável pela liberação e pela revisão de solicitações antigas ainda pendentes. Entregas concluídas e rotas iniciadas ou encerradas ficam fora do remanejamento. A saída de destino precisa aguardar liberação. A tela do motorista consulta novamente a operação a cada 30 segundos enquanto estiver visível e quando a janela recebe foco.

As planilhas aprovadas passam a gerar cartões de leitura para os motoristas atribuídos, inclusive enquanto a rota aguarda liberação. Entregas de uma importação manual em rota retida ficam visíveis ao motorista após a liberação ou quando são remanejadas para uma saída futura. A 012 calcula o valor projetado antes da inclusão e procura a saída elegível com saldo.

## Painel do gestor

Em **Rotas dos motoristas**, cada motorista ativo tem um cartão. **Ver entregas no mapa** abre o planejador com a data e a saída selecionadas. A sequência manual usa a ordem salva pelo motorista. Na ausência de uma sequência consolidada, o painel usa as posições registradas nas rotas vinculadas. O seletor **Consultar rota vinculada** abre as ações existentes daquela rota.

Os indicadores usam as entregas da data e da saída selecionadas. Cada chave NF-e com valor consistente entra uma vez. Número e série sem identificação do emitente ficam pendentes de conferência. O total dos pedidos considera apenas vínculos únicos entre pedido e NF com valores diferentes. O cálculo usa centavos e pedidos desdobrados entram uma vez. Leia os dois totais separadamente porque podem representar a mesma mercadoria.

O limite individual pode ser configurado pelo gestor no painel. Um limite em branco aparece como **A definir**. A migration 012 aplica esse valor separadamente a cada saída. A consulta distingue a origem de uma sequência salva e a ordenação manual segue disponível.

## Correspondência do SQL

A migration 007 versionada conserva o conteúdo da revisão entregue para aplicação. O SHA-256 do arquivo é `2152885cecb9f1b64dec47a29389f78a2a2624c296d1893bf046cc7ac196257e`. Esta revisão inclui uma transação com verificações das migrations anteriores, restringe a leitura de saídas futuras ao motorista proprietário e impede mudanças de saída de rotas já liberadas.

## Homologação no Preview

1. Use a branch `hml-mapa-offline-guarulhos`. Para testar os papéis reais, use um Supabase isolado de homologação. Numa base em que ainda estiverem pendentes, as migrations devem seguir a ordem [008](../supabase/migrations/202611180008_departure_sequences.sql) e [009](../supabase/migrations/202611180009_driver_operation.sql) após a 007. Configure as variáveis desse banco em **Preview** na Vercel.
2. Após autorização para publicar, use a conta conectada à equipe `petra-rotas-logistica` e selecione o projeto **existente** `rota-livre-entregas-xczc`. Pelo CLI autenticado, confirme o projeto e o ambiente na saída dos comandos. [Vínculo com o projeto](https://vercel.com/docs/cli/link) · [Deploy por ambiente](https://vercel.com/docs/cli/deploy)

   ```sh
   vercel link --project rota-livre-entregas-xczc --scope petra-rotas-logistica
   vercel deploy --environment=preview
   ```

3. Abra `/demo` para conferir a interface com dados fictícios. Para homologar a persistência e as permissões do Supabase, entre em `/` com um gestor e dois motoristas de teste. Prepare duas rotas para o mesmo motorista e confira também um lote aprovado pela distribuição por cobertura. Use **Próxima saída** para mover um pedido e repita na saída de destino. Recarregue a página, confira o histórico e teste a liberação. Use o segundo motorista para verificar o isolamento.
4. O desempate com a malha viária real continua condicionado à configuração do OSRM em Preview. [Guia de distribuição](DISTRIBUICAO.md)
5. No painel do gestor, abra um motorista com várias rotas, alterne as saídas e compare as paradas com a ordem gravada pelo motorista. Importe uma NF desdobrada em duas entregas e confira o total fiscal e a pendência gerada por um vínculo ambíguo. Cadastre e limpe o limite de homologação para verificar o estado **A definir**.
