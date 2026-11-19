# Visualizar e testar antes do Render

O código e as telas do projeto original foram mantidos. A demonstração acrescenta uma fonte de dados local, exclusivamente em `/demo`; o acesso real continua em `/`.

## Iniciar sem Supabase

```bash
npm ci
npm run dev
```

Abra `http://localhost:3000/demo` **na máquina onde o servidor estiver rodando**. A porta pode ser escolhida com `npm run dev -- --port 3001`. Nenhuma variável, conta Supabase ou senha é necessária para a demonstração. `/` também oferece o botão “Experimentar demonstração”. Não houve publicação no Render.

No ambiente Cloud desta sessão, a aplicação foi iniciada na porta 3000 e respondeu HTTP 200. O serviço gerenciado de encaminhamento de porta falhou com `timed out waiting for relay readiness`, portanto não há URL externa confirmada. Em clientes compatíveis, abra **+ → Desktop** no painel lateral e use o navegador do ambiente para acessar `http://127.0.0.1:3000/demo`. Esse endereço não aponta para o Cloud se for aberto no navegador do seu próprio computador. Alternativamente, execute os comandos acima com os arquivos do projeto no seu computador.

## Roteiro de navegação

1. A demonstração abre como gestora Marina. Explore Visão geral, Rotas de entrega, Motoristas, Veículos e Importar entregas.
2. Na faixa amarela, em **Testar como**, selecione **Motorista: Ana Lima**.
3. Ana tem duas rotas liberadas. Confira os nove cartões de entrega, abra um pedido e consulte seus valores fictícios. Selecione **Ver mapa** para localizar o pedido e conferir as outras entregas da saída.
4. Toque em um marcador numerado no mapa. No cartão de detalhes, use **Colocar como próxima**, depois **Salvar sequência**.
5. Use **Escolher sequência** para montar a ordem completa. Selecione os marcadores/cartões e use **Escolher na sequência**. Salve antes de sair da tela.
6. Experimente subir/descer nos cartões; no computador, teste arrastar. Recarregue a página para conferir a ordem salva neste navegador.
7. Selecione **Iniciar ROTA 1** e confirme. Atualize uma entrega para Entregue. A posição concluída deve permanecer fixa ao reorganizar as demais.
8. Experimente Não entregue e Reagendada, com motivo e nova data. Consulte o histórico.
9. Alterne para Marina e confira os indicadores. Exporte um Excel de dados fictícios.
10. Selecione Bruno para ver outra rota, já em andamento, com uma entrega concluída e uma ocorrência.
11. Para simular uma solicitação de segunda saída, use **Reiniciar demo**. No perfil de gestora, retenha a rota **Centro · manhã** pela configuração da rota. Os pedidos fictícios desse lote continuam visíveis para Ana enquanto aguardam liberação. Solicite pelo cartão, aprove em **Saídas e solicitações** e confira **Próximas saídas** no perfil de Ana.

## O que é demonstração

- Perfis, motoristas, veículos, clientes, endereços, notas e coordenadas são fictícios.
- Não há login real. Trocar de perfil é um controle de simulação; os filtros locais não são proteção de acesso nem RLS.
- A ordem e as alterações são gravadas somente na chave `rota-livre:demo:v1` do localStorage deste navegador/origem. Não há sincronização em tempo real entre abas, usuários ou dispositivos; abas da mesma origem podem ler os dados salvos ao recarregar.
- Reset substitui somente essa chave; não limpa sessões nem dados de outros sistemas.
- O mapa usa Leaflet, marcadores interativos e uma base SVG ilustrativa local. Não é cartografia de ruas reais, cálculo de trajetos ou otimização. Nenhum provedor externo é acionado, mesmo que o acesso real tenha tiles configurados.
- GPS é simulado; os botões não enviam destinos fictícios ao Google Maps/Waze.
- Cadastro, status e histórico operam apenas no armazenamento local. A demonstração não testa garantias transacionais, autenticação ou concorrência do Supabase.
- Parser e prévia de arquivos e exportação Excel são os componentes reais. Na demonstração, a confirmação do lote é local. **Use apenas arquivos/dados fictícios.** Nenhuma senha é gravada na demonstração.

Na faixa amarela, **Demo × banco real** abre a comparação de funcionalidades em `/demo/funcionalidades`.

## O que existe para operação real

Em `/`, permanecem Supabase Auth, RLS, RPCs de rotas/entregas, persistência PostgreSQL, histórico e API de cadastro com autorização do gestor. Esses recursos exigem o Supabase configurado conforme o README; não estão conectados neste ambiente. As migrations não foram alteradas para a demonstração. Testes de banco local são evidência das regras implementadas, mas login hospedado e homologação visual continuam necessários.

## Verificação desta alteração

Além dos 30 testes originais, sete testes verificam o cenário e o adaptador local: dados fictícios, troca de perfis, sequência persistente, versões, posições concluídas, histórico, rollback de lote duplicado, reset limitado à chave local e ausência de `fetch` no acesso a dados da demo. O build inclui `/`, `/demo`, `/demo/funcionalidades` e a API original.

Não houve teste visual automatizado de navegador/celular: a ferramenta de controle de navegador não foi disponibilizada nesta sessão. Resposta HTTP 200 e testes do adaptador não equivalem a uma inspeção visual. O sistema está pronto para você executar o roteiro acima e avaliar a interface antes de autorizar qualquer publicação.
