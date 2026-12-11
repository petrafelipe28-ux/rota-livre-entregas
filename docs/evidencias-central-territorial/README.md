# Central de Gestão Territorial: evidências de revisão

As capturas do PR #9 inicial usam a demonstração existente com dados fictícios: [desktop](./rotas-desktop.png) e [celular](./rotas-mobile.png). Não são capturas das correções posteriores.

## Evidência anterior (commit 95262abe)

O Codex relatou em 11/12/2026: 159 testes de regressão, incluindo ROTA.xlsx original (9.050 CEPs, 14 rotas e 15 nomes), 36 testes de navegador, concorrência em PostgreSQL descartável, lint, TypeScript e build. GitHub Actions #107 aprovou o commit remoto, sem comprovar todos os testes dependentes da planilha local.

## Revisão independente

A central permite incluir, remover e priorizar responsáveis cadastrados, sem autocadastro. A consulta distingue planos territoriais e legados antes de pesquisar; falhas não substituem os resultados por consultas sem filtros. Bases gravadas exibem apenas vínculos persistidos, inclusive rotas sem responsáveis.

O motor conserva o contrato de decisão e acrescenta impedimentos por pedido. A interface mostra os impedimentos retornados pelo banco, sem inferir causas. Um pedido pode ter mais de uma causa. A restrição financeira individual é verificada na seleção; a alocação exata por saída permanece na aprovação. Limites de peso ou volumes vazios requerem confirmação explícita na interface quando o motorista está disponível.

Foram acrescentados testes de remoção de todos os responsáveis, reativação, reenvio idempotente, múltiplos impedimentos e pesquisa com falha em navegador simulado. Estes novos testes exigem nova execução de CI; não atribuir a eles os resultados do commit anterior.

## Implantação

- scripts/territorial-management-preflight.sql: verificação de versão do motor e estrutura existente.
- scripts/territorial-management-postflight.sql: conferência de RLS, permissões, funções e motor.
- scripts/territorial-management-reversal-before-use.sql: ensaio conservador, bloqueado caso existam registros operacionais/territoriais; mantém tabelas e históricos. ROLLBACK por padrão. Após uso, preferir correção incremental específica. Não reaplicar a migration após reversão sem reconciliar o histórico.
- Revisar a migration incremental 20261211143617_territorial_management.sql e autorizar sua instalação separadamente.

O ambiente autenticado real, as novas capturas e a planilha original nesta revisão ainda precisam ser validados. Nenhuma migration ou publicação de produção está autorizada por este documento.
