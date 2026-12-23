'use client';

import { useCallback, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Trash2, Upload } from 'lucide-react';
import { bdHeaders, isBdWorkbook, parseBdWorkbook, type BdWorkbookRow } from '@/lib/bd-workbook';
import { parseFile } from '@/lib/imports';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { downloadDeliveryFile } from '@/lib/delivery-export';
import { Busy, Modal } from './ui';

type SavedWorkbook = {
  id: string;
  filename: string;
  row_count: number;
  created_at: string;
};
const PAGE_SIZE = 25;
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export default function BdWorkbookImport() {
  const [view, setView] = useState<'upload' | 'saved'>('upload');
  const [filename, setFilename] = useState('');
  const [rows, setRows] = useState<BdWorkbookRow[]>([]);
  const [items, setItems] = useState<SavedWorkbook[]>([]);
  const [selected, setSelected] = useState<SavedWorkbook | null>(null);
  const [selectedRows, setSelectedRows] = useState<BdWorkbookRow[]>([]);
  const [page, setPage] = useState(1);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [removeTarget, setRemoveTarget] = useState<SavedWorkbook | null>(null);
  const [routing, setRouting] = useState<{
    territorial_active: boolean;
    total: number;
    matched: number;
    pending: number;
    items: Array<{line:number;status:string;driver_id:string|null;driver_name:string|null}>;
  } | null>(null);
  const routingByLine = new Map((routing?.items ?? []).map(item => [item.line, item]));
  const routingLabels: Record<string,string> = {
    matched:'Motorista encontrado',
    cep_not_found:'CEP fora da base',
    route_mismatch:'Rota divergente',
    risk:'CEP com risco',
    driver_pending:'Motorista não definido',
    driver_ambiguous:'Mais de um motorista',
    driver_inactive:'Motorista inativo ou inválido',
    no_territorial_base:'Base territorial não encontrada',
  };


  const reload = useCallback(async () => {
    if (isDemo()) return;
    const { data, error: listError } = await db().from('delivery_workbook_imports')
      .select('id,filename,row_count,created_at')
      .is('removed_at', null).order('created_at', { ascending: false })
      .limit(200);
    if (listError) throw new Error('Não foi possível consultar as planilhas salvas. Verifique sua sessão de gestor e a migration.');
    setItems((data ?? []) as SavedWorkbook[]);
  }, []);

  async function loadFile(file?: File) {
    if (!file) return;
    setError('');
    setMessage('');
    setWorking(true);
    try {
      if (!/\.(xlsx|csv)$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
        throw new Error('Envie um arquivo CSV ou Excel de até 5 MiB.');
      }
      const records = await parseFile(file);
      if (!isBdWorkbook(records)) {
        throw new Error('Formato não reconhecido. Use PEDIDO, NOME, VALOR, CEP, ROTA e DATA DE CAPTAÇÃO.');
      }
      setRows(parseBdWorkbook(records));
      setFilename(file.name);
      setPage(1);
      setSelected(null);
    } catch (e) {
      setRows([]);
      setFilename('');
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function save() {
    if (!rows.length || isDemo()) return;
    setWorking(true);
    setError('');
    try {
      await rpc('save_delivery_workbook', { p_filename: filename, p_rows: rows });
      await reload();
      setMessage('Planilha salva como rascunho pendente. Nenhuma entrega ou rota operacional foi criada.');
      setRows([]);
      setFilename('');
      setSelected(null);
      setView('saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function openSaved(item: SavedWorkbook) {
    setWorking(true);
    setError('');
    setMessage('');
    try {
      const { data, error: readError } = await db().from('delivery_workbook_imports')
        .select('rows').eq('id', item.id).is('removed_at', null).single();
      if (readError || !data || !Array.isArray(data.rows)) throw new Error('Não foi possível ler o rascunho.');
      setSelectedRows(data.rows as BdWorkbookRow[]);
      setRouting(null);
      setSelected(item);
      setPage(1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function checkRouting() {
    if (!selected || isDemo()) return;
    setWorking(true);
    setError('');
    try {
      const data = await rpc('preview_delivery_workbook_routing', { p_workbook: selected.id });
      setRouting(data as NonNullable<typeof routing>);
      setMessage('Conferência concluída. Nenhuma entrega foi criada ou liberada.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function remove() {
    if (!removeTarget || isDemo()) return;
    const target = removeTarget;
    setWorking(true);
    setError('');
    try {
      await rpc('remove_delivery_workbook', { p_id: target.id, p_filename: target.filename });
      setRemoveTarget(null);
      if (selected?.id === target.id) {
        setSelected(null);
        setSelectedRows([]);
        setRouting(null);
      }
      await reload();
      setMessage('Rascunho excluído. Entregas e dados financeiros existentes foram preservados.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  async function downloadModel() {
    setWorking(true);
    setError('');
    try {
      const { default: Excel } = await import('exceljs');
      const book = new Excel.Workbook();
      const sheet = book.addWorksheet('B.D');
      sheet.columns = bdHeaders.map(header => ({
        header, width: header === 'NOME' || header === 'CEP' ? 45 : 24,
        style: header === 'CEP' || header === 'PEDIDO' ? { numFmt: '@' } : {},
      }));
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      downloadDeliveryFile(
        new Blob([await book.xlsx.writeBuffer()], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        'modelo-BD-pedidos.xlsx',
      );
    } catch {
      setError('Não foi possível preparar o modelo B.D.');
    } finally {
      setWorking(false);
    }
  }

  const shown = view === 'upload' ? rows : selectedRows;
  const displayName = view === 'upload' ? filename : selected?.filename ?? '';
  const maxPage = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, maxPage);
  const pageRows = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const issuesCount = shown.filter(row => row.issues.length > 0).length;

  return (
    <div className="import-page">
      <div className="section-heading">
        <div>
          <h2>Importação de pedidos · Modelo B.D</h2>
          <p>Mesmo formato da planilha: pedido, nome, valor, CEP, rota e data de captação.</p>
        </div>
        <button className="btn secondary" type="button" onClick={() => void downloadModel()} disabled={working}>
          <Download size={16} /> Baixar modelo B.D
        </button>
      </div>

      <div className="actions" role="tablist" aria-label="Planilhas de pedidos">
        <button type="button" role="tab" aria-selected={view === 'upload'}
          className={view === 'upload' ? 'btn primary' : 'btn secondary'}
          onClick={() => { setView('upload'); setPage(1); setError(''); }}>
          <Upload size={16} /> Importar planilha
        </button>
        <button type="button" role="tab" aria-selected={view === 'saved'}
          className={view === 'saved' ? 'btn primary' : 'btn secondary'}
          onClick={() => {
            setView('saved'); setPage(1); setError('');
            void reload().catch((e: unknown) => setError((e as Error).message));
          }}>
          <FileSpreadsheet size={16} /> Planilhas salvas
        </button>
      </div>

      {error && <div className="notice error" role="alert">{error}</div>}
      {message && <div className="notice success" role="status"><CheckCircle2 size={17} />{message}</div>}
      {isDemo() && <div className="notice warning">Demonstração: confira a planilha sem salvar ou excluir dados no Supabase.</div>}

      {view === 'upload' && <div className="panel import-card">
        <label className="upload-zone">
          <input type="file" accept=".xlsx,.csv" aria-label="Selecionar planilha B.D"
            disabled={working} onChange={e => {
              void loadFile(e.currentTarget.files?.[0]);
              e.currentTarget.value = '';
            }} />
          <Upload size={27} />
          <h3>Selecione sua planilha B.D</h3>
          <p>Excel ou CSV com as seis colunas originais, sem preencher campos extras.</p>
          <span className="btn primary">Selecionar arquivo</span>
          <small>Até 1.000 pedidos e 5 MiB por planilha</small>
        </label>
      </div>}

      {view === 'saved' && <div className="panel import-card">
        <div className="section-heading">
          <div>
            <h3>Planilhas salvas</h3>
            <p>Somente rascunhos B.D ainda não vinculados a entregas operacionais.</p>
          </div>
          <button className="btn secondary" type="button"
            disabled={working || isDemo()} onClick={() => void reload().catch((e: unknown) => setError((e as Error).message))}>
            Atualizar
          </button>
        </div>
        {items.length === 0 ? <p className="muted">Nenhuma planilha B.D salva.</p> :
          <div className="table-wrap">
            <table>
              <thead><tr><th>Planilha</th><th>Pedidos</th><th>Importada em</th><th>Ações</th></tr></thead>
              <tbody>{items.map(item => <tr key={item.id}>
                <td>{item.filename}</td>
                <td>{item.row_count}</td>
                <td>{new Date(item.created_at).toLocaleString('pt-BR')}</td>
                <td><div className="actions">
                  <button type="button" className="btn secondary small" disabled={working}
                    onClick={() => void openSaved(item)}>Visualizar</button>
                  <button type="button" className="btn secondary small" disabled={working || isDemo()}
                    onClick={() => setRemoveTarget(item)}><Trash2 size={14} /> Excluir</button>
                </div></td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>}

      {displayName && shown.length > 0 && <div className="panel import-card">
        <div className="section-heading">
          <div>
            <h3>{displayName}</h3>
            <p>{shown.length} pedidos · {issuesCount} linha(s) com avisos · Prévia em lotes de 25</p>
          </div>
          <span className="muted">Rascunho · não distribuído</span>
        </div>
        {view === 'saved' && selected && <div className="panel">
          <div className="actions">
            <button type="button" className="btn primary" disabled={working || isDemo()}
              onClick={() => void checkRouting()}>
              Conferir CEP, rota e motorista
            </button>
            <span className="muted">Cruzamento da planilha B.D com a base territorial; sem criar entregas.</span>
          </div>
          {routing && <>
            <p><strong>{routing.matched} de {routing.total}</strong> pedidos têm CEP, rota e motorista ativo correspondentes.
              {' '}{routing.pending} pedido(s) precisam de revisão.</p>
            {!routing.territorial_active && <div className="notice warning" role="status">
              A base territorial ainda não está ativa. Nenhuma entrega pode ser liberada automaticamente.
              Ative a base somente depois de resolver conflitos e revisar os vínculos dos motoristas.
            </div>}
          </>}
        </div>}
        <div className="notice warning">
          <AlertTriangle size={17} />
          O CEP foi separado do começo do texto original. O endereço restante não é verificado.
          DATA DE CAPTAÇÃO não é data prevista de entrega. A planilha não cria rotas nem entregas.
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr>{bdHeaders.map(header => <th key={header}>{header}</th>)}<th>Conferência</th></tr></thead>
            <tbody>{pageRows.map(row => <tr key={row.line}>
              <td>{row.pedido || '—'}</td>
              <td>{row.nome || '—'}</td>
              <td>{row.valor === null ? '—' : brl.format(row.valor)}</td>
              <td><strong>{row.cep || '—'}</strong>
                {row.endereco_original && <small>{row.endereco_original}</small>}
              </td>
              <td>{row.rota || '—'}</td>
              <td>{row.data_captacao || '—'}</td>
              <td>{routingByLine.get(row.line) ? `${routingLabels[routingByLine.get(row.line)!.status] ?? 'Revisar'}${routingByLine.get(row.line)!.driver_name ? ' · ' + routingByLine.get(row.line)!.driver_name : ''}` : (row.issues.length ? row.issues.join('; ') : 'Pendente de revisão operacional')}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="actions">
          <button className="btn secondary" type="button" disabled={currentPage === 1}
            onClick={() => setPage(v => Math.max(1, v - 1))}>Anterior</button>
          <span>Página {currentPage} de {maxPage}</span>
          <button className="btn secondary" type="button" disabled={currentPage === maxPage}
            onClick={() => setPage(v => Math.min(maxPage, v + 1))}>Próxima</button>
        </div>
        {view === 'upload' && <div className="actions">
          <button className="btn primary" type="button" disabled={working || isDemo()}
            onClick={() => void save()}>
            {working ? <Busy /> : 'Salvar planilha pendente'}
          </button>
          <p className="muted">O rascunho ficará em Planilhas salvas. Nenhuma entrega será ativada.</p>
        </div>}
      </div>}

      {removeTarget && <Modal title="Excluir planilha salva?" onClose={() => !working && setRemoveTarget(null)}>
        <p>Deseja excluir permanentemente os dados do rascunho <strong>{removeTarget.filename}</strong>?</p>
        <p>Esta ação não apaga entregas já criadas, rotas operacionais nem registros financeiros. A auditoria da exclusão será preservada.</p>
        <div className="actions">
          <button className="btn secondary" type="button" disabled={working}
            onClick={() => setRemoveTarget(null)}>Cancelar</button>
          <button className="btn primary" type="button" disabled={working} onClick={() => void remove()}>
            {working ? <Busy /> : 'Confirmar exclusão'}
          </button>
        </div>
      </Modal>}
    </div>
  );
}
