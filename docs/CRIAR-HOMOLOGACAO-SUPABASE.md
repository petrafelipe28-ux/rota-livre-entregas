# Criar o ambiente separado de homologação

O projeto operacional é `uegdwuinvypxxhszodxx`. Não altere suas credenciais, tabelas, usuários ou migrations para esta preparação. Estas instruções não criam nem configuram um projeto automaticamente.

1. No painel Supabase, escolha uma organização em que esteja disponível o plano Free e selecione **New project**. Digite `petra-rotas-homologacao`, escolha uma região adequada e crie uma senha de banco nova no gerenciador de senhas. Confirme o preço apresentado pelo painel antes de concluir; se a organização não oferecer um projeto gratuito, pare. Não envie a senha ou chaves pelo chat.
2. Aguarde o projeto ficar disponível. Confirme que seu **Project Reference** é diferente de `uegdwuinvypxxhszodxx`. Envie somente o novo identificador para que o catálogo e o destino possam ser verificados.
3. Não instale ainda os SQLs. Um projeto novo não contém a estrutura operacional; a sequência local atual depende de funções financeiras que não estão integralmente representadas como migrations na cópia. A instalação de uma base vazia ainda precisa ser reconciliada e testada integralmente. Não copie dados nem usuários da produção para preencher essa lacuna.
4. Após a base de homologação ser preparada e verificada, crie uma conta própria de gestor em **Authentication → Users** e confirme seu e-mail. Copie o UUID dessa conta. No **SQL Editor do projeto de homologação**, confira novamente o Project Reference e, seguindo o procedimento já documentado em `README.md` e `docs/SEGURANCA.md`, substitua o UUID abaixo pelo UUID conferido da conta de teste. Não execute no projeto definitivo:

```sql
UPDATE public.profiles
SET role = 'manager', name = 'Gestor de homologação'
WHERE id = 'SUBSTITUA-PELO-UUID-DO-GESTOR'::uuid
RETURNING id, name, role, active;
```

Deve retornar exatamente um perfil ativo. Se retornar zero linhas, pare e verifique se a conta foi criada e se o perfil correspondente existe; não amplie o `WHERE`. Após entrar como gestor na aplicação isolada, cadastre o motorista de homologação pelo painel. Não use metadados editáveis do usuário para conceder privilégios. Teste ambas as contas somente no projeto separado.

## Variáveis na Vercel — somente após existir a Preview isolada

No projeto de Preview escolhido, abra **Settings → Environment Variables**. Selecione somente **Preview** e restrinja as variáveis à branch de homologação indicada no deployment; não altere variáveis de **Production** nem as variáveis da branch atual até confirmar seus destinos. Para evitar mistura com o banco operacional, prefira uma branch de Preview dedicada ou um projeto Vercel separado, configurado exclusivamente para homologação.

No painel do novo Supabase, obtenha a URL e a chave pública do projeto e configure `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` com valores do projeto de homologação. Se for necessário exercitar a rota de servidor que usa privilégios administrativos, configure também `SUPABASE_SERVICE_ROLE_KEY` como variável secreta **somente no servidor e somente para essa Preview**, com a chave do projeto de homologação. Nunca use prefixo `NEXT_PUBLIC_` na chave de serviço. Depois que a migration CEP for instalada e verificada nesse ambiente, configure `NEXT_PUBLIC_CEP_DRIVER_BATCHES=1` para essa mesma Preview e gere um novo deployment: variáveis são aplicadas no build.

Antes de qualquer teste autenticado, confira no painel da Vercel que a branch e o projeto de Preview são os pretendidos e que a URL configurada aponta para o **novo** Project Reference. Não cole chaves em issues, mensagens ou arquivos versionados. A alteração de variáveis de produção não é necessária para este trabalho.

## Sequência posterior

Depois que o novo identificador for informado e a base estiver reconciliada, siga `CEP-DRIVER-HOMOLOGACAO.md` para os scripts somente leitura, migration candidata e verificação posterior. A migration CEP não deve ser aplicada em um projeto vazio ou no projeto operacional. Os testes autenticados devem usar somente o ambiente novo e dados de homologação. A reversão e a reconciliação da transferência para o próximo dia têm requisitos próprios em `RECUPERACAO-ROTAS-PROXIMO-DIA.md`.

Referências: [planos e limites Supabase](https://supabase.com/pricing), [configuração do Supabase com Next.js](https://supabase.com/docs/guides/getting-started/quickstarts/nextjs), [variáveis de ambiente na Vercel](https://vercel.com/docs/environment-variables).
