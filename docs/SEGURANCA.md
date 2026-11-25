# Segurança e conexão do Rotas

## Decisões da revisão

| Área | O que foi revisado | Proteção aplicada |
| --- | --- | --- |
| PostgreSQL | As duas migrations originais ativavam RLS, mas revogavam apenas parte dos privilégios que um projeto Supabase pode conceder por padrão. | A migration 003 revoga os privilégios existentes das seis tabelas para visitantes e contas comuns e concede os acessos mínimos. Também restringe permissões padrão do papel que aplica as migrations. Gestores e motoristas continuam usando as regras de acesso do banco. |
| Funções do banco | As funções privilegiadas dependiam da resolução de nomes no esquema público. A conferência de endereço permitia alterar uma entrega concluída enquanto a rota ainda estava em andamento. | O esquema público fica sem permissão de criação para contas comuns. O caminho de busca usa apenas esquemas controlados, com objetos qualificados nas funções novas. Entregas concluídas ficam protegidas também na conferência. Alterações de rota mantêm versão, bloqueio de linha e evento com ator e horário. |
| Documentos | O bucket era privado e tinha leitura por vínculo com a rota. No Supabase, políticas permissivas podem ser combinadas. | Políticas restritivas mantêm o isolamento de leitura e bloqueiam escrita e remoção no bucket para visitantes e usuários. Auth e Storage hospedados precisam de teste no projeto exclusivo. |
| Cadastro | O limite do POST dependia do cabeçalho de tamanho e o PATCH não tinha limite. O PATCH alterava o perfil com a chave administrativa. | Ambos os métodos leem até 4.096 bytes e validam JSON. A API verifica o token com Supabase Auth e o gestor ativo no banco. O PATCH usa o token do gestor. O POST usa a chave privilegiada apenas para criar a conta. A cota é compartilhada pelo banco entre instâncias, com até 12 tentativas válidas por gestor por janela de um minuto. |
| Sessões | Erros internos do banco e do Auth podiam aparecer na tela. | Mensagens ao usuário foram limitadas. Dados carregados são limpos ao trocar ou perder a sessão. A desativação bloqueia a leitura e as RPCs operacionais no banco, mesmo se o navegador ainda tiver um token válido. |
| Importação | A expansão XLSX era verificada apenas pelo tamanho declarado no ZIP. O CSV tinha limite de linhas depois da leitura. | O XLSX verifica a estrutura e conta os bytes produzidos pela descompressão antes de passar o arquivo ao ExcelJS. O CSV limita leitura e colunas. XML mantém o bloqueio de DTD e entidades e ganha limite de profundidade. O banco limita o lote a 1.000 linhas e 2 MiB de JSON, aplica restrições aos campos e desfaz o lote se uma linha falhar. |
| Identificação | Os índices globais tratavam um pedido ou uma nota como se fossem sempre uma única entrega. | A referência única da entrega identifica cada desdobramento. A prévia e os índices do PostgreSQL rejeitam referências repetidas sem diferenciar maiúsculas. A exportação inclui a referência e grava campos textuais como texto XLSX. |
| Navegador | Havia cabeçalhos contra enquadramento e interpretação incorreta de conteúdo, sem CSP. O texto de marcador do mapa era criado em HTML. | CSP com nonce por resposta protege os scripts do Next.js. A demonstração em produção bloqueia conexões por CSP. Leaflet usa texto para marcadores e atribuição. URLs de mapa exigem HTTPS e origem conhecida. Os destinos Google Maps e Waze continuam limitados às URLs dos provedores e abrem após confirmação, isolados da janela original. |
| Desenvolvimento | O workflow era manual. | O CI também roda em Pull Requests para `main` e em alterações na `main`. Verifica tipos, testes, build e dependências com permissões de leitura e sem variáveis do banco. Chaves, arquivos locais do Supabase e configurações npm com tokens ficam fora do Git e do pacote da Vercel. |

### Pedidos e notas com várias entregas

Preencha **Referência da entrega** no CSV/XLSX ou no painel de referências do lote XML. Use um identificador estável da operação para cada entrega e repita esse ID ao reenviar o mesmo registro. Por exemplo, duas entregas do pedido 456 podem ter as referências `456-A` e `456-B`.

Para registros sem referência, a prévia e o banco usam chave NF-e, pedido por cliente ou nota e série por cliente como critérios de duplicidade. Use referências em todos os registros de um desdobramento e em suas reimportações. Se uma entrega antiga sem referência for reprocessada com um ID novo, o sistema não consegue deduzir automaticamente que é a mesma entrega.

## Preparar exclusivamente um projeto novo e descartável

Para o projeto existente, consulte [a auditoria e o checklist operacional](AUDITORIA.md). O responsável informa que 001–012 já estão instaladas.

1. **Crie um projeto Supabase exclusivo para o Rotas.** Confira o nome, a região e o identificador do projeto no painel. Comece com contas e entregas fictícias. Mantenha o banco do CD Logística fora dessa configuração.
2. **Configure o Auth.** Habilite e-mail e senha e desative novas inscrições públicas. Defina senha mínima de 12 caracteres. Revise duração de sessão, limites de autenticação e proteção da conta administrativa no painel. Se o ambiente já estiver publicado, configure a URL do site e permita somente redirecionamentos HTTPS dos domínios controlados.
3. **Aplique as migrations manualmente no SQL Editor** na ordem abaixo, uma vez cada, na instância confirmada. Confira as tabelas, as permissões e o bucket privado `delivery-documents` ao terminar.

   1. `202611160001_initial.sql` cria tabelas, funções e políticas iniciais.
   2. `202611160002_storage.sql` cria o bucket privado e a política inicial de leitura.
   3. `202611160003_security.sql` reforça permissões, Storage, administração de motoristas, validação e duplicidade.
   4. `202611180004_driver_routes.sql` acrescenta bairro e valores opcionais e autoriza transferências manuais entre rotas planejadas sob controle de versão.
   5. `202611180005_distribution.sql` guarda as coberturas, os lotes e o histórico para gestores, com aprovação transacional e rotas planejadas que aguardam liberação.
   6. `202611180006_route_proximity.sql` permite ao servidor registrar comparações entre rotas e confirma as versões antes de gravar a atribuição.
   7. `202611180007_delivery_departures.sql` protege saídas e solicitações com RLS e reserva ao gestor a aprovação e a liberação.
   8. `202611180008_departure_sequences.sql` numera as rotas de origem e grava a sequência completa das saídas do motorista responsável em uma transação, com versões e auditoria.
   9. `202611180009_driver_operation.sql` limita ao gestor a consulta consolidada de cada motorista e a gravação do limite financeiro. A versão do limite é conferida antes da alteração e a tabela privada tem RLS.

4. **Crie o primeiro gestor.** Em Authentication → Users, adicione um usuário com e-mail confirmado. Copie o UUID da conta criada. No SQL Editor, atualize somente esse UUID de `public.profiles` para `role = 'manager'` e confira que exatamente um perfil foi alterado. O exemplo SQL está no README. Cadastre motoristas fictícios pelo painel do gestor.
5. **Configure o ambiente autorizado.** Use `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` para a URL e a chave pública do projeto. Use `SUPABASE_SERVICE_ROLE_KEY` como segredo de servidor para criar contas de motoristas. Guarde os valores no painel de Environment Variables da Vercel ou no `.env.local` para teste local. Use credenciais do ambiente de homologação em Preview e limite as de produção ao ambiente Production autorizado. A demonstração pública pode rodar sem essas variáveis. Um novo build incorpora mudanças nos valores públicos.
6. **Homologue o controle de acesso.** Teste com um gestor, dois motoristas e um visitante. Libere uma rota para cada motorista e deixe uma rota sem liberar. Confirme as leituras permitidas, a negativa nas rotas, entregas, histórico e documentos alheios, a negativa de alterações administrativas para motoristas e a perda de acesso após desativação. Confira no Supabase hospedado o comportamento de Auth, PostgREST e Storage. Há um roteiro em [TESTES.md](TESTES.md).
7. **Teste uma rota fictícia completa no celular.** Cadastre um veículo, importe uma planilha e uma NF-e fictícias, teste as referências de desdobramento, confira coordenadas, libere a rota, altere e salve a sequência, registre uma ocorrência e confirme o histórico e o Excel no gestor. Abra duas sessões e confira que a segunda recebe conflito se salvar dados que a primeira já alterou. Em `/demo`, verifique que a rede do navegador não mostra chamadas ao Supabase.
8. **Autorize a entrada de dados reais após a homologação.** Confirme responsáveis por acessos, backups, recuperação, retenção e privacidade dos dados pessoais e fiscais. Confirme que o provedor de mapas, se ativado, aceita a atribuição textual exigida e que sua origem HTTPS está configurada. Monitore limites de autenticação e erros na Vercel e no Supabase.

As verificações locais de banco usam PGlite com papéis e concessões de teste. O processo de aprovação da Vercel, a instância hospedeira do Supabase, as chaves, os limites externos de tráfego e as regras da branch no GitHub dependem da conta do responsável.

## Identidade visual

A versão horizontal foi obtida do [cabeçalho institucional do Grupo Petra](https://www.grupopetra.net.br/). O símbolo compacto e o ícone de aba foram recortados desse arquivo, preservando as proporções. Os tons `#CCB57A`, `#D18633` e `#E8E7D6` foram extraídos da imagem. O bordô `#532032` foi escolhido para as superfícies e ações do Rotas.
