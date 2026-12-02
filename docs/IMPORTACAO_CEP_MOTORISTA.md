# Importação simplificada: somente CEP e motorista

A importação agora abre, **por padrão**, no modo "Somente CEP e motorista".

## Para testar

1. Acesse **Importar entregas** na demonstração ou no painel do gestor.
2. Selecione o modo **Somente CEP e motorista**.
3. Clique em **Baixar modelo CSV**. O modelo tem somente CEP e Motorista.
4. Preencha um CEP por linha e o nome de um motorista **ativo já cadastrado**.
5. Envie o CSV UTF-8 ou um XLSX com esses campos na primeira aba.
6. Confira os CEPs, os nomes correspondentes, a quantidade por motorista e as linhas com erro.
7. Se não houver erros, use **Baixar lista conferida** para obter o planejamento normalizado.
8. Em uma sessão real de gestor, use **Salvar planejamento no Supabase**; a lista dos últimos lotes salvos será exibida abaixo da conferência.

### Exemplo (fictício)

| CEP | Motorista |
| --- | --- |
| 01001-000 | Ana Lima |
| 01310-930 | João Silva |

### Regras

- CEP deve conter **8 dígitos**. Aceita hífen ou pontuação, mas não completa automaticamente zeros à esquerda perdidos pelo Excel.
- Motorista deve corresponder, ignorando diferenças de maiúsculas e acentos, ao nome de um motorista **ativo**. Nomes repetidos/ambíguos devem ser corrigidos.
- Um mesmo CEP pode aparecer em várias linhas; o sistema não supõe que seja a mesma entrega.
- Máximo de **1.000 linhas** e **5 MiB** por planilha; apenas CSV ou XLSX.
- Os dados são conferidos e podem ser exportados. **Esta etapa não cadastra entregas**, pois o CEP e o motorista sozinhos não identificam cliente, pedido, nota ou endereço completo.
- **Na demonstração**, nenhum registro é gravado no Supabase. **Na sessão real do gestor**, apenas as tabelas separadas `cep_driver_import_batches` e `cep_driver_import_rows` recebem o planejamento. Nenhum limite financeiro, rota ou saída é alterado.
- O fluxo antigo de importação **completa de entregas** permanece disponível como opção separada.

O objetivo é começar a testar a estrutura real da planilha e a correspondência com os motoristas sem movimentar dados financeiros ou exigir migrations novas. A persistência independente já está implementada, com segurança RLS restrita ao gestor e gravação transacional que rejeita qualquer linha inválida. A migration instalada no projeto Supabase conectado é `20261202142737_cep_driver_import_staging`. As migrations financeiras 012/013 não foram alteradas. A chave pública e URL do Supabase foram configuradas na Vercel **somente para a prévia** da branch `feature/import-cep-motorista-20261202`.

**Limitação atual:** o projeto conectado não possui usuários de autenticação nem perfis cadastrados. Para testar a gravação com uma sessão real, primeiro será necessário ter um usuário gestor ativo e os motoristas ativos cadastrados. Não criamos usuários ou dados fictícios no banco real e não publicamos a prévia no domínio principal.
