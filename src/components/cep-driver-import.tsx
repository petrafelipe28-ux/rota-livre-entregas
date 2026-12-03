'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { Profile } from '@/lib/types';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { type RawRow } from '@/lib/imports';
import {saveCepDriverBatches, type CepDriverProgress} from '@/lib/cep-driver-batches';
import {
  cepDriverCsv,
  cepDriverErrorsCsv,
  cepDriverTemplateCsv,
  readCepDriverFile,
  reviewCepDriverRows,
  suggestCepDriverMapping,
  type CepDriverMapping,
} from '@/lib/cep-driver-import';

function downloadCsv(content: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function CepDriverImport({ drivers }: { drivers: Profile[] }) {
  const [rows, setRows] = useState<RawRow[]>([]);
  const [mapping, setMapping] = useState<CepDriverMapping>({ cep: '', driver: '' });
  const [fileName, setFileName] = useState('');
  const [selectedFile,setSelectedFile]=useState<File | null>(null);
  const [sheets,setSheets]=useState<string[]>([]);
  const [sheet,setSheet]=useState('');
  const [page,setPage]=useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Array<{ id: string; filename: string; row_count: number; created_at: string }>>([]);
  const [batchHistory,setBatchHistory]=useState<Array<{id:string;filename:string;total:number;confirmed:number;created_at:string}>>([]);
  const [viewPlan,setViewPlan]=useState('');
  const [planPage,setPlanPage]=useState(0);
  const [planRows,setPlanRows]=useState<Array<{line_number:number;cep:string;driver_id:string;driver_name:string}>>([]);
  const [editing,setEditing]=useState<{line:number;oldCep:string;oldDriver:string;cep:string;driver:string}|null>(null);
  const [savedId, setSavedId] = useState('');
  const [batchProgress,setBatchProgress]=useState<CepDriverProgress|null>(null);
  const [historyError, setHistoryError] = useState('');
  const demo = isDemo();
  const batchesEnabled=process.env.NEXT_PUBLIC_CEP_DRIVER_BATCHES === '1';
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const preview = useMemo(
    () => reviewCepDriverRows(rows, mapping, drivers),
    [rows, mapping, drivers],
  );
  const errorCount = preview.filter((item) => item.errors.length).length;
  const allValid = preview.length > 0 && errorCount === 0;
  const grouped = useMemo(() => {
    const count = new Map<string, number>();
    for (const row of preview) {
      if (!row.errors.length && row.driverId)
        count.set(row.driverName, (count.get(row.driverName) ?? 0) + 1);
    }
    return [...count].sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
  }, [preview]);

  const refreshHistory = useCallback(async () => {
    if (isDemo()) return;
    const { data, error: readError } = await db()
      .from('cep_driver_import_batches')
      .select('id,filename,row_count,created_at')
      .order('created_at', { ascending: false })
      .limit(10);
    if (readError) {
      setHistoryError('Não foi possível consultar os planejamentos salvos.');
      return;
    }
    setHistoryError('');
    setHistory(data ?? []);
    if (process.env.NEXT_PUBLIC_CEP_DRIVER_BATCHES === '1') {
      try {setBatchHistory(await rpc('list_cep_driver_plans',{}) as typeof batchHistory);}
      catch {setHistoryError('Não foi possível consultar os planejamentos em lotes.');}
    }
  }, []);

  async function readPlan(id:string,offset:number) {
    setError('');setBusy(true);
    try {
      const result=await rpc('read_cep_driver_plan',{p_id:id,p_offset:offset*50});
      if(!Array.isArray(result)) throw new Error('Resposta inválida do banco.');
      setPlanRows(result);setViewPlan(id);setPlanPage(offset);setEditing(null);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível consultar o planejamento.');}
    finally {setBusy(false);}
  }

  async function updatePlanRow() {
    if(!editing) return;
    setBusy(true);setError('');
    try {
      await rpc('update_cep_driver_plan_row',{p_id:viewPlan,p_line:editing.line,p_old_cep:editing.oldCep,p_old_driver:editing.oldDriver,
        p_new_cep:editing.cep.replace(/[.\s-]/g,''),p_new_driver:editing.driver});
      await readPlan(viewPlan,planPage);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível atualizar o planejamento.');}
    finally {setBusy(false);}
  }

  async function activatePlan(id:string) {
    if (!window.confirm('Confirma usar este planejamento? O planejamento ativo anterior deixará de ser usado na distribuição.')) return;
    setBusy(true);setError('');
    try {await rpc('activate_cep_driver_plan',{p_id:id});await refreshHistory();}
    catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível usar o planejamento.');}
    finally {setBusy(false);}
  }

  useEffect(() => {
    if (!demo) {
      // Start network reading asynchronously; never synchronously update React state in an effect.
      void Promise.resolve().then(() => refreshHistory());
    }
  }, [demo, refreshHistory]);

  async function savePlan() {
    if (demo || !allValid || busy) return;
    setError('');
    setBusy(true);
    try {
      if (batchesEnabled) {
        const normalized=preview.map(row=>({cep:row.cep,driver_id:row.driverId!}));
        const bytes=new TextEncoder().encode(JSON.stringify(normalized));
        const digest=await crypto.subtle.digest('SHA-256',bytes);
        const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
        const existing=await rpc('find_cep_driver_plan',{p_filename:fileName,p_hash:hash,p_sheet:sheet,p_total:normalized.length});
        if (existing!==null && typeof existing!=='string') throw new Error('Não foi possível recuperar a importação.');
        const id=existing ?? crypto.randomUUID();
        const actualId=await saveCepDriverBatches({id,filename:fileName,hash,sheet,rows:normalized,rpc,onProgress:setBatchProgress});
        const final=await rpc('get_cep_driver_plan_progress',{p_id:actualId}) as CepDriverProgress;
        setBatchProgress(final);
        if (final.confirmed!==normalized.length || final.total!==normalized.length) throw new Error('O banco ainda não confirmou todos os registros.');
        setSavedId(actualId);
        await refreshHistory();
        return;
      }
      const id = await rpc('save_cep_driver_import', {
        p_filename: fileName,
        p_rows: preview.map((row) => ({ cep: row.cep, driver_id: row.driverId })),
      });
      if (typeof id !== 'string') throw new Error('O banco não confirmou o planejamento.');
      setSavedId(id);
      await refreshHistory();
      setHistoryError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível salvar no Supabase.');
    } finally {
      setBusy(false);
    }
  }

  async function load(file: File | undefined, sheetName?:string) {
    if (!file) return;
    setError('');
    setRows([]);
    setFileName('');
    setSavedId('');
    setBatchProgress(null);
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
      setError('Escolha uma planilha CSV ou Excel (.xlsx).');
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setError('O arquivo deve ter no máximo 25 MiB.');
      return;
    }
    setBusy(true);
    try {
      const parsed = await readCepDriverFile(file,sheetName);
      const records=parsed.rows;
      setSelectedFile(file);setSheets(parsed.sheets);setSheet(parsed.selectedSheet);setPage(0);
      if ('problem' in parsed && parsed.problem) throw new Error(parsed.problem);
      if (!records.length) throw new Error('A planilha não possui linhas de dados.');
      setRows(records);
      setMapping(suggestCepDriverMapping(Object.keys(records[0])));
      setFileName(file.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível ler a planilha.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="import-page" aria-label="Importação simplificada de CEP e motorista">
      <div className="section-heading">
        <div>
          <h2>CEP + motorista</h2>
          <p>Para testar a distribuição inicial, envie uma planilha com somente duas colunas.</p>
        </div>
        <button className="btn secondary" type="button"
          onClick={() => downloadCsv(cepDriverTemplateCsv, 'modelo-cep-motorista.csv')}>
          <Download size={17} /> Baixar modelo CSV
        </button>
      </div>
      <div className="notice info">
        Esta fase confere CEPs e associa nomes aos motoristas ativos. <strong>Não cria entregas,
        rotas nem notas fiscais e não altera limites financeiros.</strong>{' '}
        {demo ? 'Na demonstração, os dados não são enviados ao Supabase.' :
          'No acesso real, o gestor pode salvar este planejamento separado no Supabase.'}
        {' '}Após a conferência, você pode baixar a lista normalizada.
      </div>
      <div className="panel import-card">
        <label className="upload-zone">
          <input aria-label="Selecionar planilha de CEP e motorista" type="file"
            accept=".csv,.xlsx" disabled={busy} onChange={(event) => {
              const file=event.target.files?.[0];
              if (file) {setSelectedFile(file);setSheets([]);void load(file);}
              event.target.value = '';
            }} />
          <span className="upload-symbol"><Upload size={28} /></span>
          <h3>Selecione sua planilha</h3>
          <p>São necessárias apenas as colunas CEP e Motorista.</p>
          <span className="btn primary">Selecionar arquivo</span>
          <small>CSV UTF-8 ou XLSX · até 50.000 registros e 25 MiB</small>
        </label>
        {sheets.length>1 && <label className="field"><span>Aba da planilha</span><select value={sheet} disabled={busy} onChange={event=>{setSheet(event.target.value);void load(selectedFile ?? undefined,event.target.value);}}>{sheets.map(item=><option key={item}>{item}</option>)}</select></label>}
        {busy && <p role="status">Conferindo arquivo…</p>}
        {error && <p role="alert" className="notice error">{error}</p>}
        {rows.length > 0 && (
          <>
            <div className="file-summary">
              <FileSpreadsheet size={24} />
              <div>
                <strong>{fileName}</strong>
                <small>{rows.length} registros encontrados</small>
              </div>
            </div>
            <div className="mapping-grid">
              <label className="field">
                <span>Coluna do CEP</span>
                <select aria-label="Coluna do CEP" value={mapping.cep}
                  onChange={(e) => setMapping((prev) => ({ ...prev, cep: e.target.value }))}>
                  <option value="">Selecione a coluna</option>
                  {headers.map((header) => <option value={header} key={header}>{header}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Coluna do motorista</span>
                <select aria-label="Coluna do motorista" value={mapping.driver}
                  onChange={(e) => setMapping((prev) => ({ ...prev, driver: e.target.value }))}>
                  <option value="">Selecione a coluna</option>
                  {headers.map((header) => <option value={header} key={header}>{header}</option>)}
                </select>
              </label>
            </div>
            <div className="preview-stats" role="status">
              <span><b>{preview.length - errorCount}</b> registros válidos</span>
              <span><b>{errorCount}</b> registros para corrigir</span>
              <span><b>{grouped.length}</b> motoristas encontrados</span>
            </div>
            {grouped.length > 0 && (
              <p className="muted">Distribuição preliminar: {grouped.map(([name, count]) =>
                name + ' (' + count + ')').join(' · ')}</p>
            )}
            <div className="table-wrap">
              <table>
                <thead><tr><th>Linha</th><th>CEP</th><th>Motorista</th><th>Conferência</th></tr></thead>
                <tbody>
                  {preview.slice(page*50,page*50+50).map((row) => (
                    <tr key={row.line}>
                      <td>{row.line}</td>
                      <td>{row.cep || '—'}</td>
                      <td>{row.driverName || '—'}</td>
                      <td>{row.errors.length ? row.errors.map((message) =>
                        <small className="text-error" key={message}>{message}</small>) :
                        <span className="muted">Pronto para exportar</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="actions"><button type="button" className="btn secondary" disabled={page===0} onClick={()=>setPage(page-1)}>Anterior</button><span>Página {page+1} de {Math.ceil(preview.length/50)}</span><button type="button" className="btn secondary" disabled={(page+1)*50>=preview.length} onClick={()=>setPage(page+1)}>Próxima</button></div>
            <div className="actions">
              {errorCount>0 && <button type="button" className="btn secondary" onClick={()=>downloadCsv(cepDriverErrorsCsv(preview),'inconsistencias-ceps.csv')}>Baixar inconsistências</button>}
              <button type="button" className="btn secondary" onClick={() => {
                setRows([]); setMapping({ cep: '', driver: '' }); setFileName(''); setError(''); setSavedId('');
              }}>Trocar planilha</button>
              {!demo && (
                <button type="button" className="btn primary" disabled={!allValid || busy || Boolean(savedId) || (!batchesEnabled && preview.length>1000)}
                  onClick={() => void savePlan()}>
                  {savedId ? 'Planejamento salvo' : busy ? 'Salvando…' : 'Salvar planejamento no Supabase'}
                </button>
              )}
              <button type="button" className="btn primary" disabled={!allValid}
                onClick={() => {
                  try {
                    downloadCsv(cepDriverCsv(preview), 'ceps-motoristas-conferidos.csv');
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : 'Confira os dados.');
                  }
                }}>
                <Download size={17} /> Baixar lista conferida
              </button>
            </div>
            {batchProgress && <div role="status"><progress aria-label="Registros confirmados pelo banco" value={batchProgress.confirmed} max={batchProgress.total} /><p>{batchProgress.confirmed} de {batchProgress.total} registros confirmados pelo banco · {batchProgress.total-batchProgress.confirmed} pendentes.</p></div>}
            {!demo && !batchesEnabled && preview.length>1000 && <p className="notice info">O salvamento de mais de 1.000 registros ainda não está habilitado neste ambiente. A conferência não grava o planejamento.</p>}
            {savedId && <p role="status" className="notice info">Planejamento registrado no Supabase com sucesso. Identificador: {savedId}</p>}
          </>
        )}
      </div>
      {!demo && (
        <div className="panel import-card">
          {batchesEnabled && <><h3>Planejamentos em lotes</h3>
            {batchHistory.length===0 && <p>Nenhum planejamento em lotes encontrado.</p>}
            {batchHistory.map(item=><p key={item.id}>{item.filename} · {item.confirmed}/{item.total} confirmados · {new Date(item.created_at).toLocaleString('pt-BR')} <button className="btn secondary small" type="button" disabled={busy} onClick={()=>void readPlan(item.id,0)}>Consultar</button> <button className="btn secondary small" type="button" disabled={busy || item.confirmed!==item.total} onClick={()=>void activatePlan(item.id)}>Usar na distribuição</button></p>)}
            {viewPlan && <><div className="table-wrap"><table><thead><tr><th>Linha</th><th>CEP</th><th>Motorista</th><th>Ação</th></tr></thead><tbody>{planRows.map(row=><tr key={row.line_number}><td>{row.line_number}</td><td>{row.cep}</td><td>{row.driver_name}</td><td><button type="button" className="btn secondary small" disabled={busy} onClick={()=>setEditing({line:row.line_number,oldCep:row.cep,oldDriver:row.driver_id,cep:row.cep,driver:row.driver_id})}>Corrigir</button></td></tr>)}</tbody></table></div><div className="actions"><button className="btn secondary" type="button" disabled={busy || planPage===0} onClick={()=>void readPlan(viewPlan,planPage-1)}>Anterior</button><span>Página {planPage+1}</span><button className="btn secondary" type="button" disabled={busy || planRows.length<50} onClick={()=>void readPlan(viewPlan,planPage+1)}>Próxima</button></div>
              {editing && <div className="panel"><h4>Corrigir linha {editing.line}</h4><label>CEP <input value={editing.cep} onChange={e=>setEditing({...editing,cep:e.target.value})} /></label><label>Motorista <select value={editing.driver} onChange={e=>setEditing({...editing,driver:e.target.value})}>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></label><div className="actions"><button className="btn primary" type="button" disabled={busy} onClick={()=>void updatePlanRow()}>Salvar correção</button><button className="btn secondary" type="button" disabled={busy} onClick={()=>setEditing(null)}>Cancelar</button></div></div>}
            </>}
          </>}
          <h3>Últimos planejamentos salvos</h3>
          {historyError && <p role="alert">{historyError}</p>}
          {!history.length && !historyError && <p>Não há planejamentos registrados.</p>}
          {history.length > 0 && (
            <div className="table-wrap"><table>
              <thead><tr><th>Arquivo</th><th>Registros</th><th>Data</th></tr></thead>
              <tbody>{history.map((item) => (
                <tr key={item.id}><td>{item.filename}</td><td>{item.row_count}</td>
                <td>{new Date(item.created_at).toLocaleString('pt-BR')}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
    </section>
  );
}
