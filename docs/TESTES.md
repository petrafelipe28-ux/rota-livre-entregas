# Verificação e homologação

## Suíte da revisão de segurança

O workflow em `.github/workflows/checks.yml` executa `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` e `npm audit`. A suíte executa as migrations em PGlite, inclusive as permissões padrão que o Supabase pode conceder. Também verifica a cota por gestor, a privacidade do bucket, a API com Supabase simulado, a CSP da demonstração e arquivos inválidos. Os testes das rotas do motorista cobrem numeração, isolamento, valores importados, recomendações por proximidade e transferências manuais sob controle de versão. A suíte de distribuição cobre coberturas ambíguas, endereço conferido, reimportação, auditoria, aprovação e proteção contra gravação parcial. O [roteiro de segurança](SEGURANCA.md) detalha os testes hospedados antes de utilizar dados reais.

## Executado nesta entrega

`npm test` usa Node.js 24 e PostgreSQL embarcado via PGlite, com as migrations do projeto e papéis/RLS de teste. Os demais testes leem arquivos CSV e XLSX reais gerados no teste, e XML NF-e sintético. Os dados fictícios são exclusivos dos testes e não são carregados no produto.

| Verificação | Evidência automatizada |
|---|---|
| Gestor e motorista | Perfis separados; perfil novo sempre motorista; metadado não promove gestor |
| Isolamento | RLS recusa rota, entrega, histórico e documento de outro motorista |
| Criação e atribuição | Somente gestor ativo cria e distribui/libera rotas |
| Escolha da rota | Motorista inicia rota liberada; unicidade impede duas simultâneas |
| Primeira parada e sequência | Algoritmo utilizado pelos marcadores/cartões + gravação/leitura dos UUIDs no PostgreSQL |
| Reorganização completa | Sequência completa, sem repetições; concluídas em índices fixos |
| Persistência | Nova leitura do banco recupera os UUIDs na ordem salva |
| Concorrência | Versão antiga recebe erro 40001 e não sobrescreve sequência |
| CSV / Excel / XML | Parse, mapeamento, campos ausentes, datas, decimais e endereços |
| XML de NF-e | Prioriza endereço de entrega, fallback sinalizado, volumes somados; rejeita entidades/DTD |
| Endereços inválidos | Prévia bloqueia campos inválidos; banco valida CEP e constraints; marcador exige conferência |
| Duplicidades | Prévia e índices únicos; lote inteiro revertido após erro |
| Status e histórico | Motivo obrigatório em ocorrências; nova data em reagendamento; ator e horário gravados |
| Desativação | Motorista desativado deixa de ler/executar rotas |
| Storage | Bucket privado; leitura de documentos pelo vínculo autorizado |
| Anônimo | Sem leitura de dados e sem execução de RPCs |

`npm run build`: build Next.js/TypeScript. `npm audit --omit=dev`: sem vulnerabilidades conhecidas no momento da entrega. Uma atualização futura das bases de advisories pode mudar esse resultado; o lockfile fixa o conjunto instalado.

## Teste opcional do Supabase hospedado

A integração hospedada exige projeto descartável identificado e `.env.hml`. Configure `HML_SUPABASE_URL`, `HML_SUPABASE_PROJECT_REF`, `HML_SUPABASE_ANON_KEY`, `HML_SUPABASE_SERVICE_ROLE_KEY` e `HML_DISPOSABLE=true`. Use credenciais exclusivas desse projeto.

```bash
ALLOW_INTEGRATION_TESTS=true npm run test:live
```

O script executa login real de gestor e dois motoristas, RPCs, RLS, persistência com nova sessão, conflito de versão, duplicidade, status e histórico. Cria contas temporárias confirmadas via Admin API sem enviar e-mail, e remove somente os UUIDs criados durante o teste. Falhas na limpeza são exibidas com o prefixo/UUIDs temporários. Restrições do plano, limites de Auth e configurações de e-mail/senha podem exigir adequação no ambiente de homologação.

**Não executado nesta entrega:** as variáveis do projeto Supabase serão configuradas pelo responsável. Os testes de banco não substituem esses testes hospedados.

## Homologação visual obrigatória antes da produção

Ainda pendente: o ambiente de desenvolvimento desta entrega não disponibilizou a ferramenta de navegador requerida para QA visual. Não há afirmação de que os fluxos abaixo foram testados em navegador/celular.

Use pelo menos Chrome e Safari, telas de 360, 390, 768 e 1440 px. Em dispositivos reais, verifique alvos de toque, teclado virtual, rolagem, zoom e leitor de tela.

1. Inicie sem variáveis: deve aparecer a configuração inicial, sem dados de demonstração.
2. Configure e entre como gestor. Tente senha incorreta; não deve haver sessão. Entre com os dados corretos.
3. Cadastre dois motoristas e um veículo. Verifique que o segredo de serviço não está no bundle/requisições do navegador. Desative e reative um motorista.
4. Crie duas rotas atribuídas ao primeiro motorista e uma ao segundo. A rota não liberada não aparece ao motorista.
5. Importe CSV e XLSX com campos remapeados. Corrija linhas inválidas; duplicadas não devem importar. Confira que um erro no lote não cria entregas parciais.
6. Importe NF-e XML individual e lote. Confira um XML com `entrega` e outro somente com `enderDest`. Não deve haver valores inventados.
7. Confira manualmente endereço, CEP e coordenadas de várias entregas. Somente as conferidas aparecem no mapa.
8. Como motorista A, tente buscar UUID de rota/entrega/documento do motorista B pela API: não deve retornar dados. Alterações também devem ser negadas.
9. Escolha entre duas rotas liberadas. Inicie a escolhida e verifique que não inicia outra simultaneamente.
10. Pelo mapa, selecione uma entrega e coloque-a como próxima. Em **Escolher sequência**, selecione todas as paradas em uma ordem diferente e salve. Todos os números devem acompanhar a sequência.
11. Pela lista, use subir/descer. No desktop, arraste um cartão. Salve e recarregue a página: a ordem deve permanecer.
12. Abra a mesma rota em duas sessões. Salve uma mudança na primeira; a segunda deve receber conflito ao salvar versão antiga.
13. Marque uma entrega como entregue. Reorganize as restantes e confira que a concluída mantém sua posição.
14. Registre em andamento, não entregue e reagendada. Confirme exigência de motivo/data e histórico com usuário, data e horário de Brasília.
15. Use **Lista**. Bloqueie o carregamento do mapa no navegador e confira a lista, os detalhes, a sequência e os status.
16. Sem internet, verifique o aviso e erros de gravação; não deve haver mensagem de sucesso sem confirmação do banco. Esta versão não promete operação offline sincronizada.
17. Abra Google Maps e Waze. Antes da confirmação, não deve haver chamada a esses provedores. Após confirmar, confira o destino enviado.
18. No gestor, filtre data/status e busque por pedido, cliente e NF. Atualize dados e compare indicadores com registros. Exporte Excel e confira filtros/quantidades.
19. Tente sair/trocar rota/recarregar com sequência não salva: deve haver aviso de descarte.
20. Alterar senha e sair da conta devem funcionar. Outro usuário no mesmo dispositivo não pode receber os dados da sessão anterior.

Somente depois dessa homologação, revisar fornecedor de mapas, backups, políticas de privacidade/retensão e autorização de publicação.

O Playwright abre o build local em Chromium a 1440 e 390 px. Execute npm run build e npm run test:visual após instalar o Chromium do Playwright. CHROME_PATH permite indicar um Chrome local. CI cobre pushes na main e na homologação e executa a auditoria npm com limiar high.
Para a limpeza privada em homologa��o descart�vel, disponibilize psql, HML_DB_PASSWORD e HML_DB_CA_FILE (CA do projeto). O script verifica a conex�o TLS antes de criar contas.
