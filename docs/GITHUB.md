# Enviar para um repositório novo no GitHub

Nesta sessão a conta GitHub conectada recusou `createRepository` com `Resource not accessible by integration`. Por escolha do responsável, a entrega é um pacote com código e histórico Git local, sem repositório remoto e sem publicação em produção.

## Opção 1 — restaurar o histórico incluído

Extraia o pacote. Na pasta `rota-livre-entrega`, o arquivo `rota-livre.bundle` contém o repositório local completo. Para restaurá-lo em uma pasta nova:

```bash
git clone rota-livre.bundle rota-livre
cd rota-livre
```

No GitHub, usando sua própria conta, crie **um repositório privado e vazio**, por exemplo `rota-livre-entregas`. Não adicione README, licença ou `.gitignore` pelo site: esses arquivos já estão no projeto. Depois:

```bash
git remote remove origin
git remote add origin https://github.com/SEU-USUARIO/rota-livre-entregas.git
git push -u origin main
git push origin v1.0.0
```

O primeiro `origin` apontava apenas para o bundle local; removê-lo não apaga arquivos. Substitua `SEU-USUARIO` pelo dono do repositório novo. Não use um repositório do CD Logística nem um repositório com trabalho anterior. Autentique-se por um método oficial do GitHub, sem colocar token na URL ou no código.

## Opção 2 — código-fonte sem histórico

A subpasta `codigo-fonte` contém todos os arquivos versionados. Para iniciar seu próprio histórico:

```bash
cd codigo-fonte
git init -b main
git add .
git commit -m "Inicia sistema independente Rota Livre"
git remote add origin https://github.com/SEU-USUARIO/rota-livre-entregas.git
git push -u origin main
```

Configure sua identidade Git local, se o Git solicitar. Não copie `.env.local` para o GitHub. A regra `.gitignore` já exclui `.env*`, preservando apenas `.env.example` vazio.

## Verificação após o envio

Confirme a visibilidade **Private**, os arquivos do código e o branch `main`. O workflow de verificações é manual, sem deploy e sem execução automática no push. Somente o execute após revisar os limites de minutos/uso da conta. Não há GitHub Pages, Vercel, domínio ou outro serviço publicado por estes comandos.

Siga o README para instalar, aplicar migrations no projeto Supabase novo e preencher as variáveis. A conexão ao banco e o envio ao GitHub são passos distintos; não precisam expor segredos.
