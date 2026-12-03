# Recuperação do backup da Agenda V2

Este procedimento é preparado para um backup que ainda precisa ser criado.
A listagem de um arquivo com `pg_restore --list` verifica sua leitura, mas
não comprova que a restauração ou a recuperação do sistema funcione.

1. Preserve o arquivo de backup e sua chave de criptografia em locais privados
   separados; registre o projeto de origem, a data e o hash do arquivo.
2. Crie um PostgreSQL 17 descartável e isolado, com extensões e papéis
   compatíveis. Confirme o destino antes de executar qualquer restauração.
3. Restaure a cópia descriptografada com `pg_restore` para o banco isolado;
   mantenha a gravação no ambiente operacional suspensa durante a avaliação.
4. Confira tabelas, contagens, permissões, políticas RLS, funções, triggers,
   histórico de migrations e integridade das entregas e da auditoria. Confira
   separadamente os objetos externos, incluindo conteúdo de Storage, quando
   existirem. Registre eventuais falhas e dependências não recuperadas.
5. Uma restauração no ambiente operacional exige um procedimento específico:
   ela pode sobrescrever dados ou perder alterações feitas após o backup.
   Compare e reconcilie essas alterações antes de decidir pela recuperação.
