# Procedimento operacional de segurança — Rota Livre Entregas

Estado: proposta operacional para homologação e aprovação do responsável. Não autoriza alterações em produção, exclusão de dados, recuperação de contas por terceiros ou execução de backup. Aplicável à branch de hardening de 14/12/2026.

## 1. Triagem e responsabilidades

O responsável pelo sistema designa um gestor para coordenar o incidente e outro responsável autorizado para revisar ações privilegiadas. Não considerar uma mensagem de WhatsApp ou pedido por e-mail prova suficiente de identidade. Em incidentes envolvendo dados pessoais, acionar imediatamente o controlador/encarregado de privacidade para avaliar obrigações de comunicação e prazos vigentes.

| Prioridade | Exemplo | Primeira ação |
|---|---|---|
| P0 | Acesso indevido a contas, vazamento confirmado ou alterações não autorizadas de rotas | Conter o acesso, preservar evidências e avisar imediatamente o responsável |
| P1 | Suspeita de sessão comprometida, perda de autenticador, falha de autorização | Investigar a conta, restringir operações de risco e validar identidade |
| P2 | Alerta de dependência, instabilidade sem evidência de exposição | Registrar, reproduzir em ambiente isolado e corrigir por PR |

## 2. Resposta a incidentes

1. Registrar identificador do incidente, horário com fuso, ambiente, origem do alerta, versão/commit, impacto estimado, ações, responsável e decisões. Não incluir senhas, tokens, códigos TOTP, QR codes, chaves privadas, dados integrais de entregas ou informações pessoais desnecessárias.
2. Consultar somente logs e eventos autorizados; correlacionar a auditoria de contas com logs de Auth e aplicação. Nomes exibidos no histórico são os atuais, e a ausência de evento não prova ausência de incidente.
3. Se houver comprometimento, desativar a conta ou revogar sessões por mecanismo autorizado conforme a versão efetivamente instalada. Revogar refresh tokens no serviço de Auth e verificar recusa de JWTs antigos nas operações protegidas; não presumir revogação instantânea universal. Se as propostas ainda não estiverem instaladas, não confiar nos novos controles.
4. Se uma credencial de serviço foi exposta, coordenar rotação no provedor e atualização das integrações sem publicar o valor. Não excluir registros de evidência.
5. Reproduzir e corrigir em homologação, executar testes positivos e negativos, obter revisão e só então liberar alteração conforme os critérios de produção.
6. Confirmar restauração da operação, acesso de gestores e motoristas autorizados, rejeição de acessos antigos e ausência de alterações logísticas indevidas. Registrar riscos residuais, causa raiz e ações preventivas.

## 3. Recuperação de MFA do gestor

- Verificar a identidade do titular por canal independente previamente autorizado, com dupla revisão para recuperação privilegiada.
- Não solicitar senha, segredo TOTP ou código de seis dígitos por mensagem. Não desligar a política geral de MFA nem reduzir papel/permissões como solução improvisada.
- O responsável autorizado usa o procedimento de recuperação do Supabase Auth compatível com o ambiente, registrando identificador da conta, aprovação, horário e resultado; revoga sessões comprometidas e remove apenas o fator confirmado como perdido, se autorizado. Não executar SQL manual em produção para contornar a autenticação.
- Validar que um gestor autorizado continua acessando o sistema. O titular realiza novo login e cadastra o novo fator em sessão própria; conferir AAL2, acesso permitido após desafio e recusa da sessão anterior.
- Se a política geral estiver ativa ou não existir outro administrador autorizado, escalar ao responsável pela infraestrutura. Não alterar políticas globais sem aprovação específica.
- Homologar previamente este fluxo com contas sintéticas e sem credenciais ou dados reais de motoristas.

## 4. Retenção e proteção de evidências

Proposta inicial a aprovar pelo controlador, não prazo legal obrigatório: conservar logs operacionais de segurança por 90 dias, eventos administrativos e registros de incidentes por 180 dias, com revisão de necessidade e finalidade ao final de cada período. Prevalecem obrigações legais, contratuais e de preservação de evidências aplicáveis. Não agendar exclusão ou alterar retenção do provedor sem aprovação e verificação das limitações do plano.

Restringir acesso aos responsáveis autorizados; não anexar exportações de dados pessoais a issues, PRs ou mensagens. Registrar revisões de acesso e exceções. Havendo incidente em investigação, suspender a eliminação dos registros pertinentes até decisão autorizada. Esta proposta não cria rotinas automáticas de exclusão, retenção ou backup.

## 5. Critérios de aceite antes da produção

- [ ] CI do commit de entrega: typecheck, lint, testes, build, Playwright, varredura de segredos, análise estática e auditoria de dependências.
- [ ] Homologação real e isolada de Auth: gestor sem fator no modo gradual, inscrição TOTP, login AAL1 bloqueado quando aplicável, desafio AAL2, sessão inválida, recuperação e revogação.
- [ ] Motoristas A/B: acesso próprio permitido e acesso cruzado rejeitado; gestores autorizados preservam as operações necessárias. Cobrir leitura e escrita, inclusive RPCs, RLS e rotas/entregas.
- [ ] Central de Segurança: histórico paginado, minimização, falha fechada, consulta de indicadores e comportamento responsivo em 390 px.
- [ ] Catálogo e ordem das propostas revisados; não reaplicar migrations antigas. Confirmar pré-requisitos, procedimento de reversão e coordenação de publicação.
- [ ] Critério de recuperação de produção aprovado pelo responsável. A execução de backup/restauração está fora deste atendimento; registrar como não executada, sem assumir que o requisito foi atendido.
- [ ] Aprovação da política de retenção e do fluxo de recuperação MFA.
- [ ] Validação logística, autorização de publicação, domínio e commit efetivamente publicado.

Os checks de CI não substituem homologação real ou prova de restauração. Não ativar MFA global, instalar propostas ou promover a produção com requisitos pendentes.
