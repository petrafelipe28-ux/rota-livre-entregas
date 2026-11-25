# Preview na Vercel

O projeto rota-livre-entregas-xczc recebe os pushes do repositório petrafelipe28-ux/rota-livre-entregas. A branch de homologação é hml-mapa-offline-guarulhos. Compare o SHA no GitHub com o status Vercel e confirme o ambiente Preview no painel do deployment.

A instalação usa npm ci e o build usa Next.js com Node 24. O CI também valida tipos, lint, testes, navegação e auditoria npm. Os dois serviços executam verificações independentes; o status Ready da Vercel sozinho não comprova que o workflow passou.

Abra /demo e selecione o perfil desejado. A demonstração redireciona para Guarulhos e usa os dados fictícios do navegador. A proteção de acesso do projeto pode exigir login na Vercel. O acesso operacional em / usa as variáveis configuradas no ambiente correspondente. Preview não implica que o Supabase associado seja descartável.

Aprovação de Production, migrações SQL, alterações de faturamento e de proteção de branches são operações separadas. Consulte o [roteiro de demonstração](DEMONSTRACAO.md) e o [checklist operacional](AUDITORIA.md).
