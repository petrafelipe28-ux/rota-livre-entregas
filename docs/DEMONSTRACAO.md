# Demonstração do Rotas — Grupo Petra

Abra `/demo`. A faixa de demonstração alterna entre perfis fictícios. As leituras e a simulação de mudança de saída usam o navegador. O acesso em `/` utiliza o Supabase configurado. Os testes de navegação estão em `tests/browser/demo.spec.ts`.

## Piloto de Guarulhos offline

Abra `/demo?mapa=guarulhos` em HTTPS ou em localhost com o build local. Ana abre por padrão. Em **Minhas entregas**, use **Ver mapa**. A base do MapLibre mostra ruas e bairros reais de Guarulhos. A primeira saída tem quatro pedidos de demonstração e a segunda tem dois, na ordem salva. Os pedidos fictícios ficam na lista, sem pontos de entrega no mapa. A entrada `/demo` redireciona para o piloto de Guarulhos.

Com conexão, use **Próxima saída** no cartão ou nos detalhes de uma entrega elegível. A mudança fictícia fica neste navegador e aparece em **Próximas saídas** e na lista do mapa. Marina pode testar o mesmo fluxo em **Saída dos motoristas**. Em modo offline, a consulta continua e a mudança de saída fica bloqueada.

1. Abra o mapa online e selecione **Preparar mapa offline**. Aguarde a confirmação, o espaço usado e o horário da última sincronização.
2. Ative o modo avião, recarregue a mesma URL e volte ao mapa. Confira **Modo offline**, os detalhes e a numeração nas duas saídas. Movimente e amplie o mapa para conferir as ruas e os rótulos do recorte.
3. Troque o perfil durante o teste e confirme que aparecem as paradas do perfil selecionado. Restaure a rede e confira que o indicador offline desaparece. Use **Apagar pacote offline** para remover o arquivo, o retrato das saídas e a cópia da tela.
4. Para testar falha de preparação, interrompa a rede durante o download e confira se a tela permite tentar novamente ao reconectar.

### Armazenamento e origem da base

O arquivo `public/guarulhos/20261123.pmtiles` tem **28.619.143 bytes**. Ele foi recortado da edição Protomaps **4.15.2 de 23/11/2026** para a caixa `-46.610,-23.525,-46.310,-23.290`, nos níveis 8 a 15, e passou em `pmtiles verify`. O mapa usa atribuição visível de OpenStreetMap e Protomaps. Os glifos Noto Sans estão no mesmo projeto com a licença OFL. [Base Protomaps e licença ODbL](https://docs.protomaps.com/basemaps/downloads) · [Recorte por PMTiles](https://docs.protomaps.com/pmtiles/cli) · [Créditos do OpenStreetMap](https://www.openstreetmap.org/copyright)

A preparação valida tamanho, SHA-256, metadados e uma leitura de ruas no MapLibre antes de ativar o arquivo no **Cache Storage**. O MapLibre usa o `FileSource` do PMTiles para ler intervalos locais. A cartografia, identificada pelo SHA-256, fica separada do cache de HTML, scripts, estilos e glifos usado pelo Service Worker. A versão anterior pode ser recuperada se a nova falhar. Uma aba que já abriu uma versão mantém a referência ao seu arquivo durante a troca.

O retrato fictício das saídas é gravado separadamente para o perfil ativo. A troca de perfil ou saída da conta limpa esse registro; a próxima sincronização repopula os pedidos autorizados, sem baixar o PMTiles. Na demo, o perfil é validado pelo adaptador fictício. Qualquer integração futura com pedidos reais deve validar as permissões no Supabase antes de persistir um retrato.

O navegador pode apagar dados locais sob pressão de armazenamento ou na limpeza dos dados do site. Safari 17 e posteriores publicam uma cota por origem de até 60% do disco para apps de navegador, sujeita a limites globais e descarte. O piloto consulta a estimativa de espaço quando a API está disponível e trata falhas de gravação. Valide Safari em um iPhone físico e Chrome em um Android físico antes de ampliar o uso. [Política de armazenamento do WebKit](https://webkit.org/blog/14403/updates-to-storage-policy/)

### Medições locais

Medições do build local no Chrome headless em Windows, desde o clique até a confirmação do pacote ou até os marcadores aparecerem. A recarga foi feita com a rede desativada pelo navegador.

| Perfil simulado | Abrir online | Preparar pacote | Abrir após recarga offline |
| --- | ---: | ---: | ---: |
| Desktop, 1366 px | 0,99 s | 0,67 s | 0,70 s |
| Android, 412 px, preparação com rede limitada | 0,68 s | 9,10 s | 0,54 s |
| iPhone, 390 px | 0,70 s | 1,12 s | 0,70 s |

O pacote total foi de **31.305.990 bytes**. O crescimento medido pela estimativa de armazenamento do Chrome foi de **31.324.672 a 31.325.838 bytes**. Os tempos são medições locais e as dimensões móveis foram simuladas no Chromium. A homologação com o Safari no iPhone deve usar versão 17.4 ou posterior para a API de cancelamento combinada utilizada pelo piloto. [Compatibilidade de AbortSignal no WebKit](https://webkit.org/blog/15063/webkit-features-in-safari-17-4/)

### Homologação em Preview

- A branch local `hml-mapa-offline-guarulhos` está prevista no filtro de Preview do projeto `rota-livre-entregas-xczc`. Após autorizar o push dessa branch, aguarde o Preview e abra o endereço de homologação no caminho `/demo?mapa=guarulhos`.
- Use a janela normal do navegador, com armazenamento habilitado. Complete qualquer autenticação de proteção do Preview antes de desligar a rede. Faça a recarga offline na mesma origem e no mesmo perfil do navegador em que o pacote foi preparado.
- A base e os glifos fazem parte do build. O piloto usa o adaptador fictício e dispensa variáveis do Supabase, migration e API cartográfica faturada.

### Publicar uma edição cartográfica

1. Gere um novo recorte da fonte licenciada. Use um nome novo em `public/guarulhos/`, mantenha a atribuição e rode `pmtiles verify <arquivo>`.
2. Meça o arquivo em bytes e calcule o SHA-256. Registre a edição, a data, o caminho local, o tamanho e o hash em `public/guarulhos-map-manifest.json`. Só altere `minimumReader` quando o formato exigir um leitor novo.
3. Versione pacote e manifesto juntos na branch de homologação. Em Preview, teste **Verificar atualização**. Conserve a edição anterior no histórico e na hospedagem enquanto ela puder ser usada para recuperação.
4. Para republicar uma edição anterior, restaure o manifesto daquela edição e mantenha o arquivo correspondente disponível. O leitor compara o conteúdo pelo SHA-256 e pode reutilizar uma cópia anterior retida.

A verificação automática ocorre após 30 dias desde a última consulta bem-sucedida. **Verificar atualização** antecipa a consulta. **Baixar atualização** permite escolher quando transferir uma edição diferente. A verificação, a ativação e a limpeza usam Web Locks para serializar operações entre abas. Se faltar espaço para a nova edição, a edição ativa permanece disponível.

### Medições da atualização versionada

Em Chrome local, a primeira instalação levou 1,21 s. A primeira consulta do manifesto levou 89 ms e a consulta do manifesto simulado da nova edição levou 3 ms. Para a edição simulada, o download levou 402 ms, o SHA-256 levou 167 ms e a gravação e ativação, após a verificação no mapa, levaram 53 ms. A recarga offline em tela móvel simulada levou 1,17 s até as paradas aparecerem.

Foram observadas duas transferências completas de cartografia, de **28.619.143** e **28.619.144 bytes**. Uma verificação com o SHA-256 idêntico evitou uma nova transferência. Alternar saídas, recarregar offline e voltar à rede não geraram novos downloads completos. A estimativa de armazenamento chegou a **61.452.430 bytes** com as duas edições retidas, frente aos cerca de 31,3 MB medidos no piloto com uma única edição. Os números de tráfego representam apenas os arquivos PMTiles e os tempos são de localhost.

A suíte automatizada cobre o prazo mensal, falhas de download e integridade, falta de espaço, concorrência simulada de duas abas, retenção e rollback. O navegador validou a primeira instalação, a ativação após a prova no MapLibre, a consulta da edição antiga durante o download, o modo offline, a reconexão, a troca de motorista, a saída da conta e a limpeza. Android e Safari no iPhone físicos ainda precisam de validação.
