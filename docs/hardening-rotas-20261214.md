# Continuidade do hardening — 14/12/2026

## Escopo e reconciliação
Branch baseada no PR #13 (0ef0343), com base de produção 3eff74b. A branch local do OpenCode não está disponível no remoto; seus documentos e alterações locais não foram sobrescritos. O catálogo real confirma a migration account_administration (20261211194902), incluindo guard, auditoria e trigger. Não reaplicar essa migration. Não executar migrations antigas 012/013 indiscriminadamente.

## Alterações implementadas no PR
- Central de Segurança na conta do gestor; inscrição TOTP, desafio antes de carregar a operação, descarte de fatores pendentes, resumo consultado no banco. Nenhum segredo TOTP registrado em log.
- MFA gradual: proposta manager_mfa_hardening.sql, com exigência AAL2 para gestor inscrito, verificação de sessão real e proteção de caminhos diretos de autorização. Política global inicialmente desativada.
- Revogação lógica das sessões: proposta session_revocation_hardening.sql, cutoff por usuário após alteração administrativa de credenciais e desativação/mudança de papel; políticas restritivas nas 15 tabelas e verificações nos caminhos RPC pertinentes. Não promete invalidar criptograficamente JWTs nem cobre automaticamente todos os fluxos de troca de senha pelo próprio titular.
- API legada de motoristas usa o mesmo guard e marcação de auditoria da administração de contas.
- CSV territorial neutraliza fórmulas precedidas de espaços, controles e caracteres invisíveis; limites da aba MOTORISTAS reforçados. Mantidos os limites existentes de descompressão XLSX.
- Backup local PowerShell preparado, sem upload para GitHub.

## Evidência dos ensaios SQL
As duas propostas foram avaliadas sobre o catálogo real, em transações revertidas, com identidades/sessões sintéticas. Após rollback: 17 perfis e 9.050 CEPs, nenhuma identidade sintética remanescente, tabelas propostas ausentes. Não houve instalação definitiva. Sequências não transacionais não são necessariamente revertidas.

| Ensaio | Resultado |
|---|---|
| Gestor sem fator no modo gradual | Permitido |
| Gestor inscrito AAL1; JWT AAL2 com sessão AAL1 | Negado |
| Gestor com sessão AAL2; sessão de recuperação/inexistente | Permitido no primeiro caso, negado nos demais |
| Motorista tentando acessar autorização administrativa | Negado |
| Sessão anterior à troca administrativa de e-mail | Negada por RLS e caminhos RPC ensaiados |
| Novo login; tentativa de reutilizar sessão após desativação/reativação | Novo login permitido; sessão antiga negada |
| 50 assinaturas administrativas, motorista autenticado e argumentos nulos tipados | 50 respostas 42501; nenhuma exceção |

Scripts reproduzíveis em supabase/tests/manager_mfa_rehearsal.sql, session_revocation_rehearsal.sql e rpc_admin_negative_rehearsal.sql. Executar apenas em ambiente isolado ou transação explicitamente revertida. O teste de 50 assinaturas comprova a barreira inicial de perfil, não todos os parâmetros válidos, concorrência nem isolamento de dados operacionais.

## Matriz de cobertura
Catálogo anterior: 62 assinaturas públicas privilegiadas executáveis por authenticated. As 50 administrativas estão enumeradas no teste SQL. As 12 restantes são helpers de autorização e caminhos mistos/operacionais; a revisão identificou necessidade de sessão válida em is_manager, can_access_route, can_read_approved_distribution, get_departure_orders, get_departure_financial_summaries, save_departure_order e move_delivery_to_next_departure. As demais operações dependem dos respectivos guards ou precisam de cenários integrados adicionais. As 24 políticas públicas foram consultadas. Ainda é necessário provar isolamento cruzado com rotas/entregas de dois motoristas e todas as operações positivas. Não remover grants legítimos indiscriminadamente.

## Implantação segura (não executada)
1. Backup criptografado atualizado, verificação de restauração e procedimento de recuperação aprovado.
2. CI completo verde e homologação de login TOTP real (não só mocks). Confirmar os guards com sessões reais e recuperação.
3. Revisar catálogo atual, hashes preflight e impacto em serviços existentes. Aplicar propostas na ordem: manager_mfa_hardening, session_revocation_hardening, security_center_audit, com plano de rollback revisado. A terceira proposta é necessária para a consulta do histórico; a interface bloqueia nova inscrição MFA enquanto resumo ou histórico não estiverem disponíveis. Não reaplicar SQL já instalado.
4. Coordenar publicação da interface e das migrations, testar gestores e motoristas autorizados. Não promover preview sem esses requisitos.
5. Inscrever um gestor por vez, validar acesso AAL2 e recuperação segura antes de prosseguir com o outro. Não ativar exigência global até ambos estarem inscritos e existir autorização específica. A mudança de hierarquia não foi implementada.
6. Só então validar domínio oficial e commit efetivamente publicado.

## Backup
scripts/backup-rotas.ps1 exige Windows autorizado, pg_dump, pg_dumpall, pg_restore, GPG, arquivos de serviço/senha locais protegidos e fingerprint completo do destinatário validado pelo responsável. Exemplo (apenas parâmetros ilustrativos):
```powershell
.\scripts\backup-rotas.ps1 -BackupRoot 'D:\BackupsRotas' -PgService 'rotas' -RecipientFingerprint '<fingerprint-validado>'
```
Não colocar conexão ou senha no comando. Usar TLS com verificação e ACL restritiva para os arquivos de configuração e pasta externa ao Git. O script cria dump, catálogo, manifesto SHA-256 e arquivo criptografado; globals sem senhas de papéis são coletados quando permitidos. Falha de globals é registrada como parcial. Não apaga backups anteriores. O catálogo legível não comprova restauração; restaurar em ambiente isolado, nunca em produção, validar Auth, Storage, Vault, configurações gerenciadas e dados separadamente. Agendar somente após teste manual e verificação da chave de recuperação. O script não foi executado no computador do Grupo Petra.

## Dependências e próximos itens
O audit anterior aponta cinco alertas moderados na cadeia ExcelJS/archiver/zip-stream/archiver-utils/glob. Não aplicar downgrade/override forçado incompatível; corrigir com versões suportadas e testar a ROTA.xlsx original. Ainda pendentes: varredura integral de segredos e análise estática, testes integrados com Auth real, estabilização comprovada do teste 390px, backup/restore real, recuperação MFA, política de retenção e resposta a incidentes, homologação logística e regularização do uso comercial da hospedagem. A Central de Segurança ainda não é um sistema completo de monitoramento de ameaças.

## Complemento de continuidade — 14/12/2026

- O commit `24c5554ad29967f1aaab0a45ebb9d335d32730bb` obteve sucesso nos checks `verify`, `secrets`, `static-analysis` e `dependency-audit`. Evidências: [CI de aplicação](https://github.com/petrafelipe28-ux/rota-livre-entregas/actions/runs/49372436727) e [CI de segurança](https://github.com/petrafelipe28-ux/rota-livre-entregas/actions/runs/49372436718). Esse resultado não comprova os checks de commits posteriores.
- A Central de Segurança passou a incluir histórico paginado; a proposta `security_center_audit.sql` depende das duas propostas anteriores. Consultar a evidência de isolamento no commit acima.
- A cobertura do workflow de segurança foi ampliada para todo PR destinado a `main` e pushes em `main`, sem filtro de caminhos. A varredura alcança o histórico Git disponível no runner, não arquivos locais não enviados.
- Procedimentos de resposta a incidentes, recuperação MFA e proposta de retenção: [RESPOSTA-INCIDENTES-E-MFA.md](RESPOSTA-INCIDENTES-E-MFA.md). Retenção sugerida ainda exige aprovação; nenhuma exclusão automática foi instalada.
- Nesta continuidade, backup/restauração não executados por instrução expressa. Isso não transforma o requisito de recuperação em aprovado. As propostas permanecem fora de produção, até aceite de homologação real e demais critérios de publicação.
