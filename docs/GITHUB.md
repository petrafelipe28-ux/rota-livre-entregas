# Baixar o projeto pelo GitHub

O projeto e a demonstração estão no repositório privado:
https://github.com/petrafelipe28-ux/rota-livre-entregas

O código foi enviado ao branch `main` após a autorização do responsável. Nenhuma publicação no Render foi realizada.

## Baixar ZIP

1. Entre no GitHub com a conta que tem acesso ao repositório.
2. Abra o repositório e clique em **Code → Download ZIP**.
3. Extraia o ZIP inteiro no Windows.
4. Abra a pasta extraída que contém `package.json` e siga `COMECAR-NO-WINDOWS.txt`.

Esse ZIP contém o código-fonte atualizado, incluindo a demonstração em `/demo`. Não contém `node_modules`, arquivos `.env.local` ou credenciais. O ZIP do GitHub não inclui a pasta `.git` nem um arquivo de histórico `.bundle`.

## Clonar com histórico (opcional)

Se você já usa Git:

```bash
git clone https://github.com/petrafelipe28-ux/rota-livre-entregas.git
cd rota-livre-entregas
```

Use sua autenticação oficial do GitHub, sem colocar tokens na URL ou no código. Nenhum comando acima publica o sistema.

## Testar no Windows

Instale Node.js 24 pelo site oficial https://nodejs.org/. Abra o Prompt de Comando na pasta que contém `package.json` e execute:

```bat
npm.cmd ci
npm.cmd run dev
```

Aguarde **Ready**, mantenha o terminal aberto e abra http://localhost:3000/demo no navegador do seu Windows. A demonstração usa dados fictícios e não exige Supabase. A operação real continua separada em `/` e depende da configuração descrita no README.

O workflow de verificações é manual e não faz deploy. Não habilite publicação ou serviços pagos sem a autorização do responsável.
