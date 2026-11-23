# Visualizar e testar antes do Render

O código e as telas do projeto original foram mantidos. A demonstração acrescenta uma fonte de dados local, exclusivamente em `/demo`; o acesso real continua em `/`.

## Iniciar sem Supabase

```bash
npm ci
npm run dev
```

Abra `http://localhost:3000/demo` **na máquina onde o servidor estiver rodando**. A porta pode ser escolhida com `npm run dev -- --port 3001`. Nenhuma variável, conta Supabase ou senha é necessária para a demonstração. `/` também oferece o botão “Experimentar demonstração”. Não houve publicação no Render.

No ambiente Cloud desta sessão, a aplicação foi iniciada na porta 3000 e respondeu HTTP 200. O serviço gerenciado de encaminhamento de porta falhou com `timed out waiting for relay readiness`, portanto não há URL externa confirmada. Em clientes compatíveis, abra **+ → Desktop** no painel lateral e use o navegador do ambiente para acessar `http://127.0.0.1:3000/demo`. Esse endereço não aponta para o Cloud se for aberto no navegador do seu próprio computador. Alternativamente, execute os comandos acima com os arquivos do projeto no seu computador.

## Roteiro de navegação

1. A demonstração abre como gestora Marina. Explore Visão geral, Rotas de entrega, Motoristas, Veículos e Importar entregas.
2. Na faixa amarela, em **Testar como**, selecione **Motorista: Ana Lima**.
3. Ana tem duas rotas liberadas. Confira os nove cartões de entrega, abra um pedido e consulte seus valores fictícios. Selecione **Ver mapa** para localizar o pedido e conferir as outras entregas da saída.
4. Toque em um marcador numerado no mapa. No cartão de detalhes, use **Colocar como próxima**, depois **Salvar sequência**.
5. Use **Escolher sequência** para montar a ordem completa. Selecione os marcadores/cartões e use **Escolher na sequência**. Salve antes de sair da tela.
6. Experimente subir/descer nos cartões; no computador, teste arrastar. Recarregue a página para conferir a ordem salva neste navegador.
7. Selecione **Iniciar ROTA 1** e confirme. Atualize uma entrega para Entregue. A posição concluída deve permanecer fixa ao reorganizar as demais.
8. Experimente Não entregue e Reagendada, com motivo e nova data. Consulte o histórico.
9. Alterne para Marina e confira os indicadores. Exporte um Excel de dados fictícios.
10. Selecione Bruno para ver outra rota, já em andamento, com uma entrega concluída e uma ocorrência.
11. Para simular uma solicitação de segunda saída, use **Reiniciar demo**. No perfil de gestora, retenha a rota **Centro · manhã** pela configuração da rota. Os pedidos fictícios desse lote continuam visíveis para Ana enquanto aguardam liberação. Solicite pelo cartão, aprove em **Saídas e solicitações** e confira **Próximas saídas** no perfil de Ana.

## O que é demonstração

- Perfis, motoristas, veículos, clientes, endereços, notas e coordenadas são fictícios.
- Não há login real. Trocar de perfil é um controle de simulação; os filtros locais não são proteção de acesso nem RLS.
- A ordem e as alterações são gravadas somente na chave `rota-livre:demo:v1` do localStorage deste navegador/origem. Não há sincronização em tempo real entre abas, usuários ou dispositivos; abas da mesma origem podem ler os dados salvos ao recarregar.
- Reset substitui somente essa chave; não limpa sessões nem dados de outros sistemas.
- O mapa usa Leaflet, marcadores interativos e uma base SVG ilustrativa local. Não é cartografia de ruas reais, cálculo de trajetos ou otimização. Nenhum provedor externo é acionado, mesmo que o acesso real tenha tiles configurados.
- GPS é simulado; os botões não enviam destinos fictícios ao Google Maps/Waze.
- Cadastro, status e histórico operam apenas no armazenamento local. A demonstração não testa garantias transacionais, autenticação ou concorrência do Supabase.
- Parser e prévia de arquivos e exportação Excel são os componentes reais. Na demonstração, a confirmação do lote é local. **Use apenas arquivos/dados fictícios.** Nenhuma senha é gravada na demonstração.

Na faixa amarela, **Demo × banco real** abre a comparação de funcionalidades em `/demo/funcionalidades`.

## O que existe para operação real

Em `/`, permanecem Supabase Auth, RLS, RPCs de rotas/entregas, persistência PostgreSQL, histórico e API de cadastro com autorização do gestor. Esses recursos exigem o Supabase configurado conforme o README; não estão conectados neste ambiente. As migrations não foram alteradas para a demonstração. Testes de banco local são evidência das regras implementadas, mas login hospedado e homologação visual continuam necessários.

## Verificação desta alteração

Além dos 30 testes originais, sete testes verificam o cenário e o adaptador local: dados fictícios, troca de perfis, sequência persistente, versões, posições concluídas, histórico, rollback de lote duplicado, reset limitado à chave local e ausência de `fetch` no acesso a dados da demo. O build inclui `/`, `/demo`, `/demo/funcionalidades` e a API original.

Não houve teste visual automatizado de navegador/celular: a ferramenta de controle de navegador não foi disponibilizada nesta sessão. Resposta HTTP 200 e testes do adaptador não equivalem a uma inspeção visual. O sistema está pronto para você executar o roteiro acima e avaliar a interface antes de autorizar qualquer publicação.
## Piloto de Guarulhos offline

Abra `/demo?mapa=guarulhos` em HTTPS ou em localhost com o build local. Ana abre por padrão. Em **Minhas entregas**, use **Ver mapa**. A primeira saída tem quatro paradas na ordem salva, incluindo uma sem coordenadas verificadas que fica na lista. A segunda saída tem duas paradas. Troque para Bruno para conferir o isolamento. A demonstração padrão em `/demo` continua disponível no mesmo projeto.

1. Abra o mapa online e selecione **Preparar mapa offline**. Aguarde a confirmação, o espaço usado e o horário da última sincronização.
2. Ative o modo avião, recarregue a mesma URL e volte ao mapa. Confira **Modo offline**, os detalhes e a numeração nas duas saídas. Movimente e amplie o mapa para conferir as ruas e os rótulos do recorte.
3. Troque o perfil durante o teste e confirme que aparecem as paradas do perfil selecionado. Restaure a rede e confira que o indicador offline desaparece. Use **Apagar pacote offline** para remover o arquivo, o retrato das saídas e a cópia da tela.
4. Para testar falha de preparação, interrompa a rede durante o download e confira se a tela permite tentar novamente ao reconectar.

### Armazenamento e origem da base

O arquivo `public/guarulhos/20261123.pmtiles` tem **28.619.143 bytes**. Ele foi recortado da edição Protomaps **4.15.2 de 23/11/2026** para a caixa `-46.610,-23.525,-46.310,-23.290`, nos níveis 8 a 15, e passou em `pmtiles verify`. O mapa usa atribuição visível de OpenStreetMap e Protomaps. Os glifos Noto Sans estão no mesmo projeto com a licença OFL. [Base Protomaps e licença ODbL](https://docs.protomaps.com/basemaps/downloads) · [Recorte por PMTiles](https://docs.protomaps.com/pmtiles/cli) · [Créditos do OpenStreetMap](https://www.openstreetmap.org/copyright)

A preparação valida os bytes e SHA-256 do arquivo antes de guardar uma resposta completa no **Cache Storage**. O MapLibre usa o `FileSource` do PMTiles para ler intervalos desse arquivo local, inclusive em áreas que o motorista ainda não visitou no mapa. O mesmo cache guarda o HTML da URL do piloto, seus scripts, estilos e glifos. Um Service Worker restrito à demonstração recupera a tela durante a recarga offline. O retrato fictício das saídas fica em uma chave própria do `localStorage`. O piloto é de leitura e usa somente o cenário fictício separado.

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
