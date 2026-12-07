# Recuperação de acesso

Na tela de acesso, **Esqueceu sua senha?** envia um link pelo Supabase Auth. O link leva a `/redefinir-senha`, onde é necessária uma sessão de recuperação válida e uma senha de pelo menos 12 caracteres. O processo não altera perfis nem cria tabelas.

Em produção, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` deve conter a chave pública ativa do projeto. A aplicação a prioriza em relação a `NEXT_PUBLIC_SUPABASE_ANON_KEY`, que permanece como alternativa para ambientes legados. Não exponha chaves secretas ao navegador. O Supabase precisa permitir o endereço oficial `https://petra-cd-rotas.vercel.app/redefinir-senha` em Authentication → URL Configuration, e o template Reset Password precisa preservar `{{ .ConfirmationURL }}`.

O envio do aplicativo usa o endereço oficial também em Previews. Use conta de teste e respeite a proteção de acesso da Preview; não solicite um link a partir da Preview até que o endereço oficial esteja preparado para recebê-lo. A recuperação só estará validada por completo quando a senha nova também permitir entrar no aplicativo.

Em 7 de dezembro de 2026, o gateway do Supabase recusou solicitações de autenticação de produção porque uma chave legada havia sido desativada. O erro da aplicação agora diferencia indisponibilidade do serviço de credenciais inválidas. Não reative a chave legada para resolver esse problema.
