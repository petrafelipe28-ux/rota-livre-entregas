# Recuperação da migration de rotas do próximo dia

O procedimento `scripts/rollback-next-day-selected-routes.sql` só reverte a
instalação quando as tabelas de unidades, vínculos e reservas estão vazias.
Ele verifica essa condição sob a mesma trava usada na criação de rotas e
interrompe a transação se houver registros. Não apague registros para forçar
a reversão: eles representam vínculos e operações que podem estar em uso.

Depois do uso da funcionalidade, suspenda as alterações operacionais e
preserve o estado e a auditoria. Prepare uma migration de recuperação específica
para os dados e dependências existentes, com reconciliação das rotas e entregas,
ou avalie restaurar um backup consistente em ambiente isolado. Uma restauração
pode perder alterações posteriores ao backup e exige reconciliação antes de
qualquer aplicação ao ambiente afetado. O rollback vazio não reverte o histórico
de migrations nem substitui uma restauração de dados.

No PostgreSQL descartável, o teste instala a migration, executa o rollback com
as tabelas vazias e confere a função anterior. Também confirma que a reversão
é bloqueada depois de criar unidades e reservas, preservando os registros.
