import { pilotPage } from '@/lib/guarulhos-pilot';

export default function DemoFeatures() {
  return (
    <main className="demo-guide">
      <a href={pilotPage} className="text-btn">
        ← Voltar à demonstração
      </a>
      <div className="notice info">
        <p>Para experimentar a transferência manual de entregas no próximo dia de trabalho com dados fictícios, use a demonstração funcional abaixo. O piloto de Guarulhos permanece em modo de consulta.</p>
        <a href="/demo?mapa=guarulhos" className="btn secondary">Testar transferência do gestor</a>
      </div>
      <span className="eyebrow">O QUE VOCÊ ESTÁ TESTANDO</span>
      <h1>Demonstração e operação real</h1>
      <p>
        Esta prévia reutiliza as telas do projeto. Não há Supabase conectado
        neste ambiente.
      </p>
      <table>
        <thead>
          <tr>
            <th>Função</th>
            <th>Em /demo agora</th>
            <th>No acesso real (/)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Gestor e motorista</td>
            <td>Troca livre de perfis fictícios; não é login nem RLS.</td>
            <td>
              Integração com Supabase Auth e permissões RLS; requer configuração
              e homologação.
            </td>
          </tr>
          <tr>
            <td>Sequência de paradas</td>
            <td>
              Interativa pelo mapa/lista. Salva no navegador e persiste ao
              recarregar.
            </td>
            <td>
              RPC transacional no PostgreSQL com controle de versão e posição
              concluída bloqueada.
            </td>
          </tr>
          <tr>
            <td>Mapa</td>
            <td>
              Cartografia real de Guarulhos e paradas de demonstração identificadas.
            </td>
            <td>
              Coordenadas conferidas pelo gestor. Base externa opcional após
              aprovação.
            </td>
          </tr>
          <tr>
            <td>Cadastros, status e histórico</td>
            <td>
              Simulados com dados locais, compartilhados entre os perfis deste
              navegador.
            </td>
            <td>
              Implementados para o Supabase; alterações gravadas e autorizadas
              no servidor.
            </td>
          </tr>
          <tr>
            <td>CSV, Excel e XML</td>
            <td>
              Parser e prévia reais. Confirmação apenas local; use arquivos
              fictícios.
            </td>
            <td>Mesma leitura; confirmação por transação no banco.</td>
          </tr>
          <tr>
            <td>Exportação Excel</td>
            <td>Arquivo real contendo os dados fictícios visíveis.</td>
            <td>Arquivo com os registros autorizados e filtros da operação.</td>
          </tr>
          <tr>
            <td>Google Maps e Waze</td>
            <td>Simulação; não abre GPS nem envia o destino fictício.</td>
            <td>Abertura externa após confirmação explícita do usuário.</td>
          </tr>
          <tr>
            <td>Otimização, PDF, fotos e rastreamento</td>
            <td>Não disponíveis.</td>
            <td>Recursos futuros; não implementados nem ativados.</td>
          </tr>
        </tbody>
      </table>
      <div className="notice warning">
        Persistência local e filtros de perfis da demonstração não validam
        segurança, concorrência ou autenticação reais. Esses pontos exigem o
        Supabase configurado e os testes de homologação.
      </div>
      <h2>Roteiro de teste</h2>
      <ol>
        <li>Abra a demonstração como gestora e navegue pelo painel.</li>
        <li>No seletor “Testar como”, escolha a motorista Ana.</li>
        <li>
          Em “Minhas entregas”, selecione “Ver mapa” no topo da tela.
          No mapa, toque em um marcador e use “Colocar como próxima”.
        </li>
        <li>Use “Escolher sequência” ou os botões de subir/descer e salve.</li>
        <li>Recarregue: a ordem deve permanecer neste navegador.</li>
        <li>
          Selecione “Iniciar ROTA 1” e confirme. Atualize o status e veja o histórico. Alterne de volta
          para a gestora para acompanhar os indicadores.
        </li>
        <li>
          Como Marina, abra “Saída dos motoristas” e use “Próxima saída” no
          cartão da rota em preparação. Informe o motivo e confirme. Consulte o
          pedido em “Próximas saídas” e troque para Ana para mover o pedido mais uma vez.
        </li>
      </ol>
      <p>
        Nada foi publicado no Render. A URL de desenvolvimento é temporária e
        depende de o ambiente continuar ativo.
      </p>
    </main>
  );
}
