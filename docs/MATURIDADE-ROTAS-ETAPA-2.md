# Etapa 2 — Maturidade, segurança e homologação
Data: 14/12/2026. Base de produção: 3b627487a18e0271b2973061b132f3982a500d7a.
Escopo: cinco prioridades. Sem execução de backup, sem remoção de dados e sem ativação global de MFA.

## 1. Segurança
- Catálogo consultado: 15 tabelas públicas com RLS; três tabelas internas sem RLS mas sem USAGE no schema private nem acesso de anon/authenticated. Revisar defesa em profundidade em homologação; não conceder políticas públicas artificiais.
- Corrige proteção do script de homologação: recusa o ref de produção conectado e a grafia antiga incorreta, mesmo com HML_DISPOSABLE=true; URL deve corresponder ao ref exato e não conter caminho, credencial, query ou fragmento.
- Instruções de MFA explicam uso do aplicativo autenticador e configuração manual; nunca enviar QR/segredo a buscadores.
- Advisor ainda reporta proteção contra senhas vazadas, função SECURITY DEFINER executável por authenticated e RLS sem política. Não remover EXECUTE de RPCs legítimas nem abrir tabelas privadas para silenciar o advisor. Revisar Auth no dashboard e validar com titular; não ativar MFA global antes de ambos gestores configurarem e testarem recuperação.

## 2. Monitoramento
Proposta security_center_health.sql: consulta exclusiva do gestor com sessão válida, somente contagens de 24h em auth.audit_log_entries, auditoria administrativa, registros não expirados, revogações e fatores pendentes. Não retorna IDs, IPs, e-mails, payloads ou segredos. Ausência de linhas não prova ausência de ataques (a fonte SQL tinha zero registros no diagnóstico). Consultar logs externos do Supabase e Vercel; monitoramento contínuo e alertas externos ainda não implantados. Não confundir tentativas de login/registro com falhas ou ataques.

## 3. Desempenho
Índices aditivos propostos para documentos por entrega e auditoria administrativa por horário. Não remover índices existentes por indicação de desuso em banco sem carga representativa. Advisor de desempenho apontou categorias de FKs sem índice, RLS initplan, tabelas sem PK, índices sem uso e múltiplas políticas permissivas. Revisão de planos e carga de 1.000/5.000/10.000 entregas deve ocorrer em base isolada; medir p50/p95, erros e concorrência, sem declarar SLA com base vazia.

## 4. Homologação
- Testes locais/CI com dados sintéticos: recusa de URL/ref de produção, validação de indicadores, acesso de gestor e motorista, MFA e revogação.
- Roteiro para aceite em ambiente descartável: importar planilha e NF-e fictícias, conferir duplicidade e CEP, liberar rota para A e B, negar acesso cruzado, reordenar, validar saídas e limite financeiro, iniciar e concluir entrega, conferir histórico e exportação, testar concorrência e celular.
- O projeto operacional não é descartável. Não executar scripts que criam/excluem usuários nele, nem simular aprovação humana de MFA. Teste com Auth real depende de ambiente separado ou roteiro manual acompanhado do titular.

## 5. Governança e privacidade — proposta para aprovação
Inventário preliminar: perfis (nome/e-mail/identificador), contas e sessões Auth, entregas (cliente/endereço/pedido/NF-e), documentos fiscais privados, histórico operacional e administrativo. Finalidades: autenticação, distribuição e execução logística, evidência operacional, segurança. Controlador/responsáveis devem confirmar bases legais, contratos, terceiros, prazos e canal do titular.
- Acesso mínimo por papel; revisar contas a cada trimestre e no desligamento. Responsáveis a designar formalmente.
- Retenção: revisar proposta de 90 dias para logs operacionais e 180 dias para eventos de segurança; não aplicar exclusão automática ou reduzir prazos legais/fiscais.
- Solicitações de titulares: registrar identificador, confirmar identidade sem coletar credencial, encaminhar ao responsável, mapear dados/fornecedores, responder por canal autorizado; preservar quando houver obrigação legal ou investigação.
- Incidentes: seguir RESPOSTA-INCIDENTES-E-MFA.md e avaliar comunicação com o responsável por privacidade conforme legislação aplicável.
- Revisar contratos Supabase/Vercel, hospedagem comercial, localização e transferência internacional, plano/limites e fornecedores. Não declarar conformidade LGPD sem aprovação jurídica/organizacional.

## Liberação
CI completo, ensaio SQL revertido, validação pós-instalação, publicação e aceite real são etapas distintas. Nenhum backup foi executado. Não registrar recuperação comprovada sem teste de restauração autorizado. Não marcar percentual como certificação ou probabilidade de resistência a ataques.
