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
- **Nenhum registro é gravado no Supabase** nesse modo e nenhum limite financeiro, rota ou saída é alterado.
- O fluxo antigo de importação **completa de entregas** permanece disponível como opção separada.

O objetivo é começar a testar a estrutura real da planilha e a correspondência com os motoristas sem movimentar dados financeiros ou exigir migrations novas. A persistência desse planejamento no banco poderá ser adicionada em uma segunda fase, após definição do modelo de dados e homologação.
