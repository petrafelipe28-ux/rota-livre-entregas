# Central de Gestão Territorial: evidências de revisão

As capturas usam a demonstração existente com dados fictícios: [desktop](./rotas-desktop.png) e [celular](./rotas-mobile.png).

Validações locais em 11/12/2026:

- Suíte de regressão: 159 testes aprovados, incluindo ROTA.xlsx original, 9.050 CEPs, 14 rotas e 15 nomes.
- Importador e distribuição em banco isolado: preparação, aprovação, isolamento dos motoristas, filtros, padrão optativo, exceção diária, revisão de conflito e bloqueio de RISCO.
- Concorrência em PostgreSQL isolado: disputa por capacidade e limites financeiros por saída.
- Navegador: 36 testes aprovados em 1440 e 390 pixels, com autenticação simulada e dados fictícios.
- Lint, TypeScript e build aprovados. O build de testes usa credenciais públicas fictícias e não acessa o Supabase de produção.
- A migration adicional foi ensaiada com ROLLBACK em banco descartável. Não foi instalada em produção.

Pontos para revisão antes de implantação:

- A tela permite vincular nomes existentes e corrigir conflitos, mas não oferece inclusão/remoção de responsáveis nem alteração de prioridade de uma rota já gravada.
- Pendências com motivo genérico `cep_driver_review` são exibidas como revisão territorial, sem afirmar qual impedimento específico ocorreu.
- A interface autenticada não foi validada contra o Supabase de produção; os testes de navegador usam respostas simuladas e o banco isolado valida as RPCs.
- Revisar e autorizar a migration incremental e a estratégia de recuperação antes de qualquer instalação em produção.
