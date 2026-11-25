# Rotas · Grupo Petra

Para preparar e homologar o novo Supabase, consulte o [roteiro de segurança](docs/SEGURANCA.md).

O fluxo do gestor para importar, exportar e distribuir entregas por cobertura está descrito no [guia de distribuição](docs/DISTRIBUICAO.md).

## Prévia online na Vercel

O projeto está preparado para publicação na Vercel como Next.js com Node.js 24.x. A demonstração em `/demo` não exige variáveis do Supabase. Para publicar pelo navegador, sem instalar Node.js no Windows, siga [o passo a passo da Vercel](docs/VERCEL.md). A hospedagem precisa ser autorizada na conta Vercel; a URL HTTPS final será a retornada pelo deploy concluído. O plano gratuito depende de elegibilidade e não há contratação automática de serviços pagos.

## Baixar e testar no Windows

Repositório privado: https://github.com/petrafelipe28-ux/rota-livre-entregas

No GitHub, use **Code → Download ZIP** (é necessário estar conectado à conta com acesso). Extraia todo o ZIP e abra a pasta que contém `package.json`. Instale Node.js 24 pelo site oficial https://nodejs.org/ e siga `COMECAR-NO-WINDOWS.txt`.

No Prompt de Comando aberto nessa pasta:

```bat
npm.cmd ci
npm.cmd run dev
```

Aguarde a mensagem **Ready**, mantenha o terminal aberto e acesse http://localhost:3000/demo no Chrome do seu Windows. A demonstração não exige Supabase. Nenhum desses comandos publica no Render.


## Prévia sem Supabase (adicionada após a entrega inicial)

Para testar o projeto existente antes de publicar no Render, execute `npm run dev` e abra `/demo`. Há perfis de gestor e motoristas, rotas/entregas fictícias, mapa real de Guarulhos com MapLibre e PMTiles e sequência persistente apenas no navegador. O acesso real em `/` permanece separado e depende do Supabase. A faixa amarela identifica a demonstração e permite alternar perfis/reiniciar os dados. Consulte [o roteiro e as limitações](docs/DEMONSTRACAO.md). Não houve deploy no Render.

A demonstração fica em `/demo` e salva os dados fictícios no navegador. A suíte cobre banco, demonstração, importação, API, CSP e escolha da sequência.

Sistema independente para gestão de entregas. Next.js 16, React 19, TypeScript, Tailwind CSS 4, Supabase Auth/PostgreSQL e Leaflet. Sem vínculo, infraestrutura ou dados do CD Logística. Nenhum serviço pago ou publicação é necessário para desenvolver.

O motorista escolhe a rota liberada e a sequência de paradas, pelo mapa ou pela lista. A sequência é gravada no PostgreSQL, com versão para impedir sobrescritas concorrentes e com posições de entregas concluídas imutáveis.

## Estado desta entrega

Implementação das fases 1–3 em código: autenticação integrada ao Supabase, perfis, cadastro de motoristas/veículos, criação/atribuição/liberação de rotas, planejamento manual, mapa, importações CSV/XLSX/XML com prévia, status/histórico, indicadores e exportação Excel.

**Não está publicado.** O responsável informou que configurará as variáveis de ambiente. Sem essas variáveis, a aplicação apresenta instruções de configuração, e não uma operação simulada. Não há usuários, senhas ou entregas fictícias no produto.

As migrations e regras de acesso foram executadas em PostgreSQL embarcado (PGlite), com 30 testes automatizados aprovados na entrega inicial, além de build e auditoria de dependências. Login hospedado, APIs do Supabase e interação visual em celular precisam de homologação após a conexão. A configuração de mapas é explicada abaixo; nenhum fornecedor de geocodificação/roteamento é ativado.

## 1. Requisitos e instalação

- Node.js 24 e npm.
- Um projeto Supabase novo e exclusivo, criado pelo responsável. Escolha a região segundo seus requisitos de dados.
- Não reutilize banco, credenciais, domínio ou autenticação de outro sistema.

```bash
npm ci
cp .env.example .env.local
```

Preencha `.env.local`, sem enviar segredos em conversas ou ao Git:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://SEU-PROJETO.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=SUA_CHAVE_PUBLICA_ANON_OU_PUBLISHABLE
SUPABASE_SERVICE_ROLE_KEY=SUA_CHAVE_SECRETA_APENAS_NO_SERVIDOR
```

A chave pública permite conexão, mas **as políticas RLS protegem os dados**. A chave de serviço é exclusiva do servidor e habilita o cadastro de motoristas pela API autenticada do gestor. Nunca coloque uma chave secreta em variável `NEXT_PUBLIC_*`. Sem a chave de serviço, login e rotas continuam usando RLS, mas o cadastro administrativo de contas ficará indisponível.

## 2. Banco, Auth e Storage

No SQL Editor do **novo projeto**, aplique uma vez e nesta ordem:

1. `supabase/migrations/202611160001_initial.sql`
2. `supabase/migrations/202611160002_storage.sql`
3. `supabase/migrations/202611160003_security.sql`
4. `supabase/migrations/202611180004_driver_routes.sql`
5. `supabase/migrations/202611180005_distribution.sql`
6. `supabase/migrations/202611180006_route_proximity.sql`
7. `supabase/migrations/202611180007_delivery_departures.sql`
8. `supabase/migrations/202611180008_departure_sequences.sql`
9. `supabase/migrations/202611180009_driver_operation.sql`

10. `202611230010_direct_departure_moves.sql`
11. `202611230011_optional_departure_reason.sql`
12. `202611230012_first_departure_invoice_limit.sql`

O responsável informa aplicação manual das versões 001–012. O catálogo efetivo e o histórico do CLI exigem conferência independente. Consulte [auditoria e operação](docs/AUDITORIA.md).

No painel Authentication:

- Desative o cadastro público; usuários são provisionados pelo gestor.
- Ative login por e-mail/senha. Adote senha mínima de 12 caracteres e as proteções disponíveis no seu plano.
- Configure limites de tentativas e políticas de sessão adequadas à operação.
- Crie o primeiro usuário gestor manualmente em **Authentication → Users → Add user**, com e-mail confirmado. O trigger criará um perfil de motorista por padrão.

Promova **somente o UUID desse usuário conhecido** no SQL Editor:

```sql
update public.profiles
set role = 'manager', name = 'Nome do gestor'
where id = 'UUID-EXATO-DO-USUARIO-CRIADO';
```

Não existe promoção por metadados do usuário nem tela de autoatribuição de gestor. Outros gestores são provisionados pelo mesmo processo privilegiado. Motoristas são cadastrados no painel do sistema, com senha inicial entregue pessoalmente por canal seguro; não há envio automático de e-mail. Eles podem trocar a senha em **Minha conta**. Recuperações podem ser feitas pelo responsável no painel Auth; não há fluxo público de recuperação nesta versão.

Storage cria `delivery-documents`, privado, com leitura condicionada ao vínculo documental e à rota autorizada. Upload de comprovantes/fotos/assinaturas fica reservado para a fase futura; não há política pública de upload. Os XMLs e planilhas atuais são processados no navegador e os dados extraídos vão para o banco após confirmação; o arquivo original não é arquivado.

## 3. Executar

```bash
npm run dev
```

Abra `http://localhost:3000`. Após mudar variáveis, reinicie o servidor. Para produção futura, execute `npm run build` e `npm start`, ou configure Vercel com as mesmas variáveis de ambiente. **Nenhum deploy é realizado por este projeto ou workflow.** Publicação deve aguardar autorização e homologação. Variáveis `NEXT_PUBLIC_*` entram no bundle durante o build, portanto exigem rebuild se alteradas.

## 4. Fluxo operacional

### Conferência de rotas pelo motorista

O motorista começa em **Minhas entregas** e vê os cartões de suas entregas autorizadas, mesmo quando pertencem a rotas diferentes. Use **Ver entrega** ou **Próxima saída** no cartão e **Ver mapa** no topo. **Organizar entregas** permite salvar a sequência completa de uma saída. O início da rota continua exigindo confirmação. [Entregas, saídas e homologação](docs/SAIDAS.md)

No CSV ou Excel, mapeie as colunas opcionais **Bairro**, **Valor da NF** e **Valor do pedido**. O XML preenche somente o total fiscal `total/ICMSTot/vNF` e o bairro do endereço escolhido. Valores ausentes aparecem como **Valor não informado**. Os dois valores também saem em colunas distintas na exportação Excel.

O gestor pode selecionar uma entrega pendente e abrir **Revisar agrupamento**. A sugestão usa exclusivamente coordenadas conferidas. Ela exige dois pontos da rota candidata a até 3 km em linha reta, nenhum ponto conferido da candidata a mais de 8 km e uma diferença de pelo menos 500 m em relação às alternativas comparadas. Sem evidência suficiente, o gestor escolhe manualmente. A transferência exige confirmação e só ocorre entre rotas planejadas do mesmo motorista e da mesma data. A entrega vai para o fim da rota escolhida, com registro no histórico de origem e destino.

### Gestor

1. Entre com seu usuário gestor.
2. Cadastre motoristas e veículos.
3. Crie uma rota com data, região, motorista e veículo opcional. Ela nasce não liberada.
4. Em **Importar entregas**, baixe o modelo CSV ou envie sua planilha/XMLs.
5. Mapeie colunas, selecione a rota de destino, confira a prévia e confirme o lote inteiro.
6. Abra os cartões da rota e use **Conferir endereço** para corrigir endereço/CEP e informar latitude/longitude conferidas em fonte autorizada. Até essa conferência, a entrega fica na lista, sem marcador.
7. Em **Atribuição / liberar**, confirme o responsável e libere a rota.
8. Acompanhe o painel, filtre por data/status, busque pedido/cliente/NF e exporte Excel. Use **Atualizar dados** para buscar mudanças da equipe; não há rastreamento nem atualização por GPS.

### Motorista

1. Entre com sua conta: apenas rotas próprias e liberadas são retornadas pelo banco.
2. Selecione **Ver mapa** no topo de **Minhas entregas**.
3. Clique em **Escolher sequência**. Toque em marcadores ou cartões e use **Escolher na sequência** para montar primeira, segunda, terceira parada etc. Paradas não escolhidas continuam no fim, na ordem anterior; concluídas preservam suas posições.
4. Alternativamente, use subir/descer ou arraste os cartões no computador. No celular, os botões evitam depender de arrastar e soltar.
5. Use **Salvar sequência**. A ordem só é confirmada após sucesso no banco. O sistema alerta ao tentar sair ou recarregar com edição pendente. Se outro usuário alterou a rota, será solicitado recarregar.
6. Inicie a rota escolhida. Só uma rota por motorista pode ficar em andamento. A rota precisa ter entregas e liberação.
7. Abra a entrega, confirme o envio do destino e escolha Google Maps ou Waze. O aplicativo externo calcula seu próprio percurso.
8. Registre status/observações. Não entregue e reagendada exigem motivo; reagendada também exige nova data. Quando não restam pendentes/em andamento, a rota é finalizada, com ocorrências preservadas no relatório. O reagendamento registra a previsão; não cria automaticamente outra rota.

**Entregue é um estado final nesta versão.** Não há correção retroativa de conclusões pela interface. Isso preserva o histórico e evita deslocar posições concluídas; correções extraordinárias exigem procedimento administrativo auditado fora do produto.

## 5. Mapas, privacidade e modalidade sugerida

O mapa usa Leaflet local e coordenadas validadas pelo gestor. Sem provedor externo, ele apresenta marcadores em um plano geográfico com pan/zoom, sem ruas ou trajetos inventados. Sem coordenadas, o estado vazio explica a conferência necessária. **Lista** está disponível a qualquer momento, inclusive quando o mapa falhar.

Não há geocodificação, coleta de localização ou envio automático de endereços. Antes de ativar uma base cartográfica, o responsável deve aprovar fornecedor, licença, custos e privacidade. Tiles externos podem revelar IP e região visualizada, mesmo sem receber o endereço em texto. Após essa aprovação, configure:

```dotenv
NEXT_PUBLIC_MAP_TILES_URL=https://PROVEDOR-APROVADO/{z}/{x}/{y}.png
NEXT_PUBLIC_MAP_ATTRIBUTION=ATRIBUICAO-EXIGIDA-PELO-PROVEDOR
```

Não remova atribuições obrigatórias. Não inclua tokens secretos em URLs públicas. Se o fornecedor exigir credencial secreta, implemente um proxy autenticado no servidor.

**Modo manual está implementado.** Modo sugerido, otimização e conexões por ruas dependem de um provedor de roteamento futuro aprovado. O contrato `src/lib/routing.ts` prepara essa extensão e valida se a resposta contém todas as paradas e cálculos reais. Nenhuma estimativa fictícia de distância/tempo ou promessa de “rota mais rápida” é exibida. Uma futura sugestão deverá virar rascunho revisável antes de usar a mesma gravação transacional de sequência.

## 6. Importações

- CSV UTF-8 com delimitador detectado; cabeçalhos na primeira linha.
- XLSX: primeira aba, sem fórmulas, até 1.000 linhas e 60 colunas. Limites de ZIP interno reduzem risco de descompactação excessiva.
- XML NF-e individual ou lote de até 100 arquivos, máximo de 1.000 entregas no total. Recusa XML malformado e declarações DTD/entidades.
- 5 MB por arquivo e 25 MB por lote de arquivos. XML e planilha são lidos localmente. O banco aceita até 2 MiB de dados estruturados por lote. PDF/DANFE fica para uma fase futura.
- Identificadores fiscais e CEP devem ser células de **texto** para preservar zeros e as 44 posições da chave. Números já arredondados pelo Excel não podem ser recuperados pelo sistema.
- Datas: `AAAA-MM-DD` ou `DD/MM/AAAA`; números decimais aceitam vírgula ou ponto sem separador de milhar.
- Cliente, endereço, cidade, UF, CEP e ao menos pedido/NF/chave são obrigatórios. Ausências são exibidas na prévia e precisam ser corrigidas. Volumes/peso ausentes permanecem nulos.
- O XML prioriza `entrega`; na ausência, usa `dest/enderDest` com aviso. Endereços de qualquer origem precisam de conferência manual antes de aparecer no mapa.
- Importações vão para uma rota de destino por lote. Motorista/rota informados na planilha precisam coincidir com o destino selecionado, pelo nome exato ou UUID. Separe lotes para destinos diferentes.
- Para desdobrar um pedido ou uma nota, informe uma referência única para cada entrega. O sistema rejeita a mesma referência em reimportações. Sem referência, vale a conferência por chave NF-e, pedido por cliente ou nota/série/cliente. Veja os exemplos no [roteiro de segurança](docs/SEGURANCA.md).
- O banco revalida constraints e unicidade em uma transação. Um erro desfaz o lote inteiro, inclusive em importações concorrentes. Não há importação parcial silenciosa.

## 7. Segurança e arquitetura

- `profiles`: papel/ativação; `routes`: motorista, liberação e versão; `deliveries`: ordem/endereço/status; `events`: histórico imutável para usuários; `vehicles`: frota; `documents`: base para futuras evidências.
- Todas as tabelas de negócio têm RLS. Motorista acessa somente rotas próprias e liberadas, e documentos vinculados. Gestores ativos acessam a operação inteira deste banco independente; não é uma aplicação multiempresa.
- Rotas/entregas só mudam por RPCs com `security definer`, `search_path` fixo, autorização interna e locks de linha. Chamadas anônimas não executam essas funções. Não adicione tabelas/views sem revisar permissões e RLS.
- Reordenar exige o conjunto completo dos UUIDs, sem repetição, com a versão lida. Status/importação/validação/atribuição também atualizam a versão. A sequência concluída não pode ser deslocada.
- A API de cadastro verifica o JWT no Supabase e o papel/ativação do gestor antes de usar a chave de serviço. Metadados de cadastro não podem elevar privilégios.
- Sessões usam Supabase Auth; somente a sessão é persistida pelo SDK no navegador. Nenhuma cópia das entregas é guardada em localStorage. Use dispositivo protegido, HTTPS e saída da conta em aparelhos compartilhados.
- Não há telemetria de endereços, coordenadas automáticas, rastreamento, analytics de terceiros ou logs de arquivos/senhas escritos pela aplicação.
- Bucket privado preparado, com upload futuro fechado por padrão. LGPD, retenção, backups, atendimento a titulares, controle de acesso e plano de recuperação precisam ser definidos pelo responsável antes da operação real.

## 8. Verificação

```bash
npm run typecheck
npm test
npm run build
npm audit --omit=dev
```

O teste de banco executa **as migrations reais** em PGlite/PostgreSQL com papéis `authenticated` e `anon`, `auth.uid()` de teste e estruturas mínimas de Auth/Storage. Testa RLS e RPCs de verdade, sem simular retorno do banco. Ele não substitui a homologação do serviço Supabase Auth/Storage hospedado.

A integração hospedada é opcional e usa exclusivamente o projeto descartável identificado em .env.hml. Veja as credenciais e a limpeza em [TESTES.md](docs/TESTES.md).

```bash
ALLOW_INTEGRATION_TESTS=true npm run test:live
```

Use somente projeto de homologação novo, nunca banco com operação real. O script cria contas/rotas de teste, testa logins e isolamento, grava/lê sequência com duas sessões, verifica duplicidades e limpa apenas os registros temporários criados por ele. A chave de serviço fica no processo, sem ser impressa. Consulte `docs/TESTES.md` para a lista de homologação visual, inclusive em celular.

O GitHub Actions roda em Pull Requests para `main`, em alterações na `main` e em disparos manuais. O workflow verifica tipos, testes, build e dependências. Custos e limites do CI dependem da conta GitHub.

## 9. O que fica para depois

Otimização automática, roteamento por ruas, leitura PDF/DANFE, fotos/comprovantes/assinaturas, localização autorizada, captura offline com sincronização, correção retroativa auditada e replanejamento automático de ocorrências. Há contrato para roteamento e tabelas/bucket privados para documentos, mas esses recursos futuros não são anunciados como ativos.

Publicação e homologação visual aguardam configuração e autorização do responsável. Nenhum projeto Supabase, serviço de mapas pago, domínio ou ambiente de produção foi criado automaticamente.
