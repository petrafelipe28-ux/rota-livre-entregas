# Importação B.D — requisitos e pendências

## Objetivo
Importar PEDIDO, NOME, VALOR, CEP, ROTA e DATA DE CAPTAÇÃO. Não exigir motorista, UF, cidade, referência ou campos fiscais no formulário. Preservar dados originais.

## Alterações parciais registradas
- 31c54b6: aliases dos cabeçalhos.
- ff2cc72: extração de CEP no início de célula com endereço.
- 8a5094a: modelo e mapeamento de seis colunas.

## Pendências de implementação
- [ ] Revisar ambas as modalidades de importação e a edição de linhas; não ocultar campos ainda obrigatórios sem resolver o contrato de persistência.
- [ ] Integrar CEP normalizado + rota ao cadastro territorial ativo, respeitando prioridades e disponibilidade de motoristas; sem correspondência ou conflito, encaminhar a pendências sem inventar dados.
- [ ] Aceitar registros incompletos em estágio de revisão, sem criar entregas operacionais inválidas. Ajustar RPCs, validações e migrações Supabase com controle de acesso.
- [ ] Preservar data de captação sem confundi-la com data prevista de entrega.
- [ ] Histórico na mesma página, com nome, data, quantidade, status e ações de consulta e exclusão por lote.
- [ ] Exclusão transacional com confirmação, autorização e proteção de entregas em operação/finalizadas; permitir reimportação quando seguro.
- [ ] Testar XLSX/CSV, CEP com endereço, zeros iniciais, valores monetários, datas, duplicidades, conflitos territoriais e exclusão isolada.
- [ ] Executar lint, typecheck, testes e build; validar migrações em ambiente de teste antes de produção.
- [ ] Revisar PR, integrar à main e verificar deploy e fluxo real.

## Estado
Implementação parcial, não validada integralmente. Não considerar pronta nem publicar antes dos testes. Não incluir dados pessoais da planilha no repositório público.
