# Publicar a demonstração na Vercel sem instalar programas

Para habilitar o ambiente real futuramente, use o [roteiro de segurança](SEGURANCA.md) e configure as variáveis do Supabase apenas no ambiente autorizado.

O projeto já está no repositório privado exclusivo:
https://github.com/petrafelipe28-ux/rota-livre-entregas

Não é necessário reenviar a pasta Downloads, criar outro sistema ou alterar qualquer repositório do CD Logística/Gest-o-Gb. Use o código do branch `main` já enviado ao GitHub.

## Preparação feita no código

- Next.js preservado; nenhuma funcionalidade nova foi adicionada para esta publicação.
- `vercel.json` seleciona Next.js, instala com `npm ci` e compila com `npm run build`.
- Node.js `24.x` definido em `package.json`, para usar a mesma versão principal validada.
- `/demo` usa somente dados fictícios e armazenamento no navegador; não exige Supabase.
- Não há migrations nem comandos de provisionamento no build ou na instalação.
- `.env*` e `.vercel/` ignorados no Git; somente `.env.example`, vazio, é versionado.

## Alternativa oficial: prévia temporária sem login

O guia oficial https://vercel.com/get-started.md também documenta um deploy temporário via Vercel CLI. Esse fluxo foi executado no ambiente remoto, sem instalar nada no Windows do responsável. Ele fornece um endereço HTTPS de curta duração e um link privado para resgatar a publicação em uma conta Vercel.

O prazo é definido pelo servidor e informado no retorno do deploy. Para manter a prévia, o responsável abre o link privado, entra na Vercel, escolhe sua conta/equipe elegível e confirma **Transfer** ou **Accept and Transfer**. Não compartilhe o link de resgate. Nenhum link de resgate, token ou arquivo `.vercel/anonymous.json` deve ser enviado ao GitHub.

O deploy temporário não conecta automaticamente o projeto ao GitHub nem autentica o MCP. Depois do resgate, a conexão com este repositório pode ser revisada em **Project → Settings → Git → Connect Git Repository**. Não vincule outro repositório ou configure banco real nesta etapa.

Documentação: https://vercel.com/docs/deployments/deploy-without-logging-in e https://vercel.com/docs/deployments/claim-deployments.

## Antes de clicar em Deploy

O plano Hobby é gratuito, destinado a uso pessoal/não comercial conforme as regras da Vercel. Não presuma elegibilidade por ser uma demonstração: se a finalidade for comercial, confira as condições da plataforma. Não selecione Pro, teste de Pro, cartão, upgrade ou serviços adicionais sem autorização. Não altere a visibilidade do repositório para contornar restrições.

Condições oficiais: https://vercel.com/pricing e https://vercel.com/legal/terms.

## Onde clicar

1. Abra https://vercel.com/new no Chrome.
2. Entre ou crie sua conta com **Continue with GitHub**, usando `petrafelipe28-ux`. Escolha Hobby somente se disponível e adequado ao seu uso.
3. Em **Import Git Repository**, localize `rota-livre-entregas` e clique em **Import**.
4. Se o repositório privado não aparecer, clique em **Adjust GitHub App Permissions** (ou **Configure GitHub App**). No GitHub, selecione a conta `petrafelipe28-ux`, escolha **Only select repositories**, adicione apenas `rota-livre-entregas` e clique em **Install** ou **Save**. Volte à Vercel e atualize a lista.
5. Na tela **Configure Project**, mantenha:

| Campo | Valor |
| --- | --- |
| Project Name | `rota-livre-entregas` ou outro nome livre que você escolher |
| Framework Preset | Next.js |
| Root Directory | `./` (a pasta que contém `package.json`) |
| Install Command | `npm ci` (já no repositório) |
| Build Command | `npm run build` (já no repositório) |
| Output Directory | Padrão do Next.js; não use `dist` ou `out` |
| Node.js Version | 24.x (já no repositório) |
| Environment Variables | Vazio para esta demonstração |

6. Não adicione Supabase, banco, mapas externos, domínio pago, integração de armazenamento ou outros serviços. Não copie variáveis de outro projeto. Caso sua conta possua variáveis compartilhadas, confira que este projeto não herda credenciais de produção.
7. Clique em **Deploy** e aguarde o status **Ready**. Esta operação cria a hospedagem pública da demonstração; não configura uma operação real.
8. Clique em **Visit**, copie o endereço HTTPS exibido pela Vercel e acrescente `/demo` ao domínio, mantendo o domínio exato retornado.
9. Abra esse endereço no Chrome do computador e no celular. O link exato só pode ser confirmado depois que a Vercel concluir o deploy; não assuma que o nome do projeto será o domínio final.

## Acesso público e compartilhamento

Se o link pedir login da Vercel, pode ser um endereço protegido de Preview. No projeto, confira **Domains** para usar o domínio principal ativo. Para a demonstração pública solicitada, revise **Settings → Deployment Protection** e a proteção aplicada a esse ambiente. Não habilite uma exceção que exponha dados reais: este projeto, nesta etapa, deve conter somente a demonstração fictícia. Código privado no GitHub e site público são configurações distintas.

## Se houver erro de autor do commit

Repos privados em contas Hobby podem ter restrições de autoria. Caso o deploy diga que o autor não tem acesso:

1. Abra https://github.com/petrafelipe28-ux/rota-livre-entregas/blob/main/README.md enquanto estiver conectado à sua conta.
2. Clique no lápis **Edit this file**.
3. Acrescente uma frase verdadeira, por exemplo: “Prévia demonstrativa solicitada pelo responsável.”
4. Clique em **Commit changes**, selecione o branch `main` se oferecido e confirme o commit com a sua conta.
5. Volte à Vercel e use **Redeploy** ou aguarde o novo deploy automático. Confira que sua conta GitHub está vinculada à Vercel.

Não troque o autor dos commits existentes, não compartilhe credenciais e não contrate outro plano automaticamente. Documentação: https://vercel.com/docs/deployments/troubleshoot-project-collaboration.

## O que testar em /demo

1. A demonstração abre como a gestora Marina, com indicadores e rotas fictícias.
2. Em **Testar como**, selecione a motorista Ana.
3. Abra **ROTA 1**, confira os pedidos e selecione **Mostrar mapa**. Toque no marcador de uma entrega, use **Colocar como próxima** e salve a sequência.
4. Use os botões subir/descer ou **Escolher sequência**. Recarregue para confirmar o salvamento neste navegador.
5. Alterne para a gestora e confira os dados. A sincronização da demonstração é local, sem banco e sem sincronização entre dispositivos.
6. Em **Importar entregas**, use apenas planilhas/XMLs fictícios. Leitura/prévia são implementadas; a confirmação da demonstração grava somente no navegador.
7. A base do mapa é ilustrativa local. Nenhum endereço é enviado a serviços de geocodificação e não há otimização de percursos reais.

Nenhum sucesso nesses testes certifica o sistema para operação real. Login real, RLS hospedado, banco, privacidade e regras operacionais continuam sujeitos à configuração e homologação posteriores.
