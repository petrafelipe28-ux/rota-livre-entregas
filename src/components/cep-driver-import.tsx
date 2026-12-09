'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { Profile } from '@/lib/types';
import { db, rpc } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { type RawRow } from '@/lib/imports';
import {saveCepDriverBatches, type CepDriverProgress} from '@/lib/cep-driver-batches';
import { normalizeOperationalName } from '@/lib/territorial-workbook';
import type { DriverNameResolution } from '@/lib/territorial-driver-matching';
import TerritorialDriverDay from './territorial-driver-day';
import {
  cepDriverCsv,
  cepDriverErrorsCsv,
  cepDriverTemplateCsv,
  readCepDriverFile,
  reviewCepDriverRows,
  suggestCepDriverMapping,
  summarizeRouteWorkbook,
  type CepDriverMapping,
  type RouteWorkbookRow,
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
  const [routeRows,setRouteRows]=useState<RouteWorkbookRow[]>([]);
  const [confirmDuplicates,setConfirmDuplicates]=useState(false);
  const [routeSelections,setRouteSelections]=useState<Record<string,string>>({});
  const [nameResolutions,setNameResolutions]=useState<DriverNameResolution[]>([]);
  const [nameSelections,setNameSelections]=useState<Record<string,string>>({});
  const [rowSelections,setRowSelections]=useState<Record<string,{route:string;driver:string}>>({});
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
  const [planRows,setPlanRows]=useState<Array<{line_number:number;cep:string;driver_id:string | null;driver_name:string | null;route_metadata?:RouteWorkbookRow & {selectedRoute?:string}}>>([]);
  const [editing,setEditing]=useState<{line:number;oldCep:string;oldDriver:string;cep:string;driver:string}|null>(null);
  const [routeEditing,setRouteEditing]=useState<{line:number;route:string;driver:string;metadata:RouteWorkbookRow & {selectedRoute?:string}}|null>(null);
  const [routeOptions,setRouteOptions]=useState<string[]>([]);
  const [groupRoute,setGroupRoute]=useState('');
  const [groupDriver,setGroupDriver]=useState('');
  const [savedId, setSavedId] = useState('');
  const [batchProgress,setBatchProgress]=useState<CepDriverProgress|null>(null);
  const [historyError, setHistoryError] = useState('');
  const [territorialMessage,setTerritorialMessage]=useState('');
  const demo = isDemo();
  const batchesEnabled=process.env.NEXT_PUBLIC_CEP_DRIVER_BATCHES === '1';
  const routeSavingEnabled=batchesEnabled && process.env.NEXT_PUBLIC_CEP_ROUTE_WORKBOOK === '1';
  const routeSummary=useMemo(()=>summarizeRouteWorkbook(routeRows,drivers),[routeRows,drivers]);
  const namesByRoute=useMemo(()=>{
    const names=new Map<string,{name:string;routes:Set<string>}>();
    for(const row of routeRows) for(const route of row.routes) for(const name of row.routeDrivers[normalizeOperationalName(route).replace(/^0+(?=\d)/,'')] ?? []) {
      const key=normalizeOperationalName(name), item=names.get(key) ?? {name,routes:new Set<string>()};
      item.routes.add(route);names.set(key,item);
    }
    return names;
  },[routeRows]);
  const previewRoutes=useMemo(()=>[...new Set(routeRows.flatMap(row=>row.routes))].filter(route=>route.trim().toLowerCase()!=='risco').sort((a,b)=>a.localeCompare(b,'pt-BR',{numeric:true})),[routeRows]);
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
      let result:unknown;
      try {result=await rpc('read_cep_route_plan',{p_id:id,p_offset:offset*50});}
      catch {result=await rpc('read_cep_driver_plan',{p_id:id,p_offset:offset*50});}
      if(!Array.isArray(result)) throw new Error('Resposta inválida do banco.');
      if(result.some(row=>row.route_metadata)) {
        const options=await rpc('list_cep_route_options',{p_id:id});
        if(!Array.isArray(options)) throw new Error('Não foi possível consultar as rotas.');
        setRouteOptions(options.map(item=>item.route));
      } else setRouteOptions([]);
      setPlanRows(result);setViewPlan(id);setPlanPage(offset);setEditing(null);setRouteEditing(null);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível consultar o planejamento.');}
    finally {setBusy(false);}
  }

  async function resolveRouteRow() {
    if(!routeEditing) return;
    setBusy(true);setError('');
    try {
      await rpc('resolve_cep_route_row',{p_id:viewPlan,p_line:routeEditing.line,p_route:routeEditing.route,
        p_driver:routeEditing.driver || null,p_old:routeEditing.metadata});
      await readPlan(viewPlan,planPage);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível vincular a rota.');}
    finally {setBusy(false);}
  }

  async function refreshDriverNames(names:string[]) {
    const all:DriverNameResolution[]=[];
    for(let offset=0;offset<names.length;offset+=1000) {
      const response=await rpc('resolve_territorial_driver_names',{p_names:names.slice(offset,offset+1000)});
      if(!Array.isArray(response)) throw new Error('O banco não confirmou os vínculos de motoristas.');
      all.push(...response as DriverNameResolution[]);
    }
    setNameResolutions(all);
  }

  async function bindDriverName(name:string) {
    const profile=nameSelections[normalizeOperationalName(name)];
    if(!profile) return;
    setBusy(true);setError('');
    try {
      await rpc('bind_territorial_driver_name',{p_name:name,p_profile:profile,p_expected:null});
      for(const id of new Set([savedId,viewPlan].filter(Boolean)))
        await rpc('refresh_single_driver_territorial_plan',{p_id:id});
      await refreshDriverNames([...namesByRoute.values()].map(item=>item.name));
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível vincular o motorista.');}
    finally {setBusy(false);}
  }

  async function resolveRouteGroup() {
    if(!groupRoute || !groupDriver || !window.confirm(`Vincular os CEPs pendentes da rota ${groupRoute} ao motorista escolhido? CEPs com rotas conflitantes ou já vinculados não serão alterados.`)) return;
    setBusy(true);setError('');
    try {
      const count=await rpc('resolve_cep_route_group',{p_id:viewPlan,p_route:groupRoute,p_driver:groupDriver});
      if(typeof count!=='number') throw new Error('O banco não confirmou a vinculação.');
      await readPlan(viewPlan,planPage);
      window.alert(`${count} CEP(s) vinculados pelo banco.`);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível vincular a rota.');}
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

  async function activateTerritorialBase(id:string) {
    if(!window.confirm('Usar este planejamento como base territorial para novas distribuições?')) return;
    setBusy(true);setError('');setTerritorialMessage('');
    try {
      await rpc('activate_territorial_base',{p_id:id});
      setTerritorialMessage('Base territorial ativada para novas distribuições.');
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível ativar a base territorial.');}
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

  async function saveRoutePlan() {
    if(demo || busy || !routeSavingEnabled || !routeRows.length || (routeSummary.duplicates>0 && !confirmDuplicates) || routeRows.some(row=>!/^\d{8}$/.test(row.cep) || row.cep==='00000000' || !row.routes.length)) return;
    setBusy(true);setError('');
    try {
      const normalized=routeRows.map(({cep,...metadata})=>({cep,driver_id:null,route_metadata:metadata}));
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(normalized)));
      const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
      const existing=await rpc('find_cep_driver_plan',{p_filename:fileName,p_hash:hash,p_sheet:sheet,p_total:normalized.length});
      if(existing!==null && typeof existing!=='string') throw new Error('Não foi possível recuperar a importação.');
      const id=await saveCepDriverBatches({id:existing ?? crypto.randomUUID(),filename:fileName,hash,sheet,rows:normalized,rpc,onProgress:setBatchProgress});
      const final=await rpc('get_cep_driver_plan_progress',{p_id:id}) as CepDriverProgress;
      setBatchProgress(final);
      if(final.confirmed!==normalized.length || final.total!==normalized.length) throw new Error('O banco ainda não confirmou todos os registros.');
      setSavedId(id);
      try {
        for(let index=0;index<normalized.length;index++) {
          const choice=rowSelections[String(index)];
          if(choice?.route && choice.driver) await rpc('resolve_cep_route_row',{
            p_id:id,p_line:index+1,p_route:choice.route,p_driver:choice.driver,p_old:normalized[index].route_metadata,
          });
        }
        for(const [route,driver] of Object.entries(routeSelections)) if(driver)
          await rpc('resolve_cep_route_group',{p_id:id,p_route:route,p_driver:driver});
        await rpc('refresh_single_driver_territorial_plan',{p_id:id});
      } catch {
        await refreshHistory();
        throw new Error('Planejamento salvo, mas há vínculos por conferir. Consulte o histórico antes de tentar novamente.');
      }
      await refreshHistory();
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível salvar o planejamento.');}
    finally {setBusy(false);}
  }

  async function load(file: File | undefined, sheetName?:string) {
    if (!file) return;
    setError('');
    setRows([]);
    setRouteRows([]);
    setNameResolutions([]);setNameSelections({});
    setConfirmDuplicates(false);
    setRouteSelections({});
    setRowSelections({});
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
      if ('routeRows' in parsed && parsed.routeRows) {
        if (!parsed.routeRows.length) throw new Error('A aba ROTA não possui registros.');
        setRouteRows(parsed.routeRows);setFileName(file.name);
        if(!demo) {
          const names=[...new Map(parsed.routeRows.flatMap(row=>row.driverNames).map(name=>[normalizeOperationalName(name),name])).values()];
          await refreshDriverNames(names);
        }
        return;
      }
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
          <p>Envie CEP e Motorista ou uma planilha com as abas ROTA e MOTORISTAS.</p>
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
      {!demo && <TerritorialDriverDay drivers={drivers} />}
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
          <p>São aceitas as colunas CEP e Motorista ou as abas ROTA e MOTORISTAS.</p>
          <span className="btn primary">Selecionar arquivo</span>
          <small>CSV UTF-8 ou XLSX · até 50.000 registros e 25 MiB</small>
        </label>
        {sheets.length>1 && <label className="field"><span>Aba da planilha</span><select value={sheet} disabled={busy} onChange={event=>{setSheet(event.target.value);void load(selectedFile ?? undefined,event.target.value);}}>{sheets.map(item=><option key={item}>{item}</option>)}</select></label>}
        {busy && <p role="status">Conferindo arquivo…</p>}
        {error && <p role="alert" className="notice error">{error}</p>}
        {routeRows.length>0 && <>
          <div className="file-summary"><FileSpreadsheet size={24}/><div><strong>{fileName}</strong><small>{routeRows.length} CEPs ou linhas inválidas após consolidar duplicidades</small></div></div>
          <div className="preview-stats" role="status"><span>{routeSummary.read} linhas lidas</span><span>{routeSummary.duplicates} linhas repetidas</span><span>{routeSummary.conflicts} CEPs com rotas conflitantes</span><span>{routeSummary.risk} CEPs RISCO</span><span>{routeSummary.found.length} motoristas ativos reconhecidos</span></div>
          {(demo || nameResolutions.length===0) && routeSummary.missing.length>0 && <p className="notice info">Motoristas não encontrados ou inativos: {routeSummary.missing.join(', ')}. Solicite o cadastro ou vínculo ao gestor.</p>}
          {(demo || nameResolutions.length===0) && routeSummary.ambiguous.length>0 && <p className="notice info">Nomes ambíguos para revisão: {routeSummary.ambiguous.join(', ')}.</p>}
          {!demo && nameResolutions.length>0 && <div className="panel"><h4>Motoristas informados na planilha</h4>
            <p>Vincule cada nome ao cadastro existente uma única vez. Nomes não encontrados permanecem pendentes.</p>
            {nameResolutions.map(result=>{const key=normalizeOperationalName(result.input_name);const info=namesByRoute.get(key);return <div key={key}>
              <strong>{result.input_name}</strong> · Rotas {[...(info?.routes ?? [])].join(', ') || '—'} · {result.driver_code ?? (result.status==='ambiguous'?'Nome ambíguo':result.status==='inactive'?'Motorista inativo':'Pendente')}
              {(result.status==='missing' || result.status==='ambiguous') && <><label> Motorista cadastrado <select value={nameSelections[key] ?? ''} disabled={busy} onChange={event=>setNameSelections(current=>({...current,[key]:event.target.value}))}>
                <option value="">Selecione</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option key={driver.id} value={driver.id}>{driver.name}</option>)}
              </select></label><button type="button" className="btn secondary small" disabled={busy || !nameSelections[key]} onClick={()=>void bindDriverName(result.input_name)}>Vincular nome</button></>}
            </div>;})}
          </div>}
          {routeSummary.duplicates>0 && <label><input type="checkbox" checked={confirmDuplicates} onChange={event=>setConfirmDuplicates(event.target.checked)}/> Confirmo a consolidação das linhas repetidas, preservando os números das linhas e as divergências para revisão.</label>}
          <details><summary>Escolher responsável por rota</summary><p>Escolha explicitamente um motorista ativo para cada rota. CEPs com rotas conflitantes e RISCO continuam pendentes para revisão individual.</p>{previewRoutes.map(route=><label className="field" key={route}><span>Rota {route}</span><select value={routeSelections[route] ?? ''} onChange={event=>setRouteSelections(current=>({...current,[route]:event.target.value}))}><option value="">Pendente de escolha</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></label>)}</details>
          <p className="notice info">Abas ROTA e MOTORISTAS cruzadas. Os nomes são preservados; cada CEP permanece pendente de vinculação e conflitos ou RISCO não recebem atribuição automática.</p>
          <div className="table-wrap"><table><thead><tr><th>Linhas</th><th>CEP</th><th>Rota</th><th>Motorista principal informado</th><th>Motorista adicional informado</th><th>Situação</th><th>Escolha individual</th></tr></thead><tbody>
            {routeRows.slice(page*50,page*50+50).map((row,index)=>{const key=String(page*50+index),choice=rowSelections[key] ?? {route:'',driver:''};return <tr key={`${row.lines[0]}-${index}`}><td>{row.lines.join(', ')}</td><td>{row.cep || '—'}</td><td>{row.routes.join(', ') || '—'}</td><td>{row.routes.map(route=>row.routeDrivers[route.trim().toLocaleLowerCase('pt-BR').replace(/^0+(?=\d)/,'')]?.[0]).filter(Boolean).join(', ') || '—'}</td><td>{row.routes.flatMap(route=>row.routeDrivers[route.trim().toLocaleLowerCase('pt-BR').replace(/^0+(?=\d)/,'')]?.slice(1) ?? []).join(', ') || '—'}</td><td>{row.errors.join(' ') || (row.risk ? 'RISCO: sem atribuição automática' : 'Pendente de vinculação')}</td><td>{!row.risk && <><select aria-label={`Rota para CEP ${row.cep}`} value={choice.route} onChange={e=>setRowSelections(current=>({...current,[key]:{route:e.target.value,driver:''}}))}><option value="">Escolher rota</option>{row.routes.map(route=><option key={route} value={route}>{route}</option>)}</select><select aria-label={`Responsável pelo CEP ${row.cep}`} value={choice.driver} disabled={!choice.route} onChange={e=>setRowSelections(current=>({...current,[key]:{...choice,driver:e.target.value}}))}><option value="">Pendente</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></>}</td></tr>})}
          </tbody></table></div>
          <div className="actions"><button type="button" className="btn secondary" disabled={page===0} onClick={()=>setPage(page-1)}>Anterior</button><span>Página {page+1} de {Math.ceil(routeRows.length/50)}</span><button type="button" className="btn secondary" disabled={(page+1)*50>=routeRows.length} onClick={()=>setPage(page+1)}>Próxima</button></div>
          {!demo && <button type="button" className="btn primary" disabled={busy || !!savedId || !routeSavingEnabled || (routeSummary.duplicates>0 && !confirmDuplicates) || routeRows.some(row=>!/^\d{8}$/.test(row.cep) || row.cep==='00000000' || !row.routes.length)} onClick={()=>void saveRoutePlan()}>{savedId ? 'Planejamento salvo' : busy ? 'Salvando…' : 'Salvar planejamento pendente'}</button>}
          {!demo && !routeSavingEnabled && <p className="notice info">A gravação deste formato ainda não está habilitada neste ambiente. A prévia não grava dados.</p>}
          {batchProgress && <div role="status"><progress aria-label="Registros confirmados pelo banco" value={batchProgress.confirmed} max={batchProgress.total}/><p>{batchProgress.confirmed} de {batchProgress.total} registros confirmados pelo banco.</p></div>}
          {savedId && <p role="status" className="notice info">Planejamento registrado no Supabase. Identificador: {savedId}</p>}
        </>}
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
            {territorialMessage && <p role="status">{territorialMessage}</p>}
            {batchHistory.length===0 && <p>Nenhum planejamento em lotes encontrado.</p>}
            {batchHistory.map(item=><p key={item.id}>{item.filename} · {item.confirmed}/{item.total} confirmados · {new Date(item.created_at).toLocaleString('pt-BR')} <button className="btn secondary small" type="button" disabled={busy} onClick={()=>void readPlan(item.id,0)}>Consultar</button> <button className="btn secondary small" type="button" disabled={busy || item.confirmed!==item.total} onClick={()=>void activatePlan(item.id)}>Usar na distribuição</button> <button className="btn secondary small" type="button" disabled={busy || item.confirmed!==item.total} onClick={()=>void activateTerritorialBase(item.id)}>Ativar base territorial</button></p>)}
            {viewPlan && <>{routeOptions.length>0 && <div className="panel"><h4>Vincular CEPs pendentes de uma rota</h4><p>CEPs conflitantes e já vinculados permanecem para revisão individual.</p><label>Rota <select value={groupRoute} onChange={e=>setGroupRoute(e.target.value)}><option value="">Selecione</option>{routeOptions.filter(route=>route.trim().toLowerCase()!=='risco').map(route=><option key={route} value={route}>{route}</option>)}</select></label><label>Responsável <select value={groupDriver} onChange={e=>setGroupDriver(e.target.value)}><option value="">Selecione</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></label><button className="btn secondary" type="button" disabled={busy || !groupRoute || !groupDriver} onClick={()=>void resolveRouteGroup()}>Vincular rota</button></div>}<div className="table-wrap"><table><thead><tr><th>Linha</th><th>CEP</th><th>Rota / nomes informados</th><th>Responsável</th><th>Ação</th></tr></thead><tbody>{planRows.map(row=><tr key={row.line_number}><td>{row.line_number}</td><td>{row.cep}</td><td>{row.route_metadata ? `${row.route_metadata.routes.join(', ')} · ${row.route_metadata.driverNames.join(', ')}` : '—'}</td><td>{row.driver_name ?? 'Pendente'}</td><td>{row.route_metadata ? <button type="button" className="btn secondary small" disabled={busy} onClick={()=>setRouteEditing({line:row.line_number,route:row.route_metadata?.selectedRoute ?? (row.route_metadata!.routes.length===1 ? row.route_metadata!.routes[0] : ''),driver:row.driver_id ?? '',metadata:row.route_metadata!})}>Vincular / revisar</button> : <button type="button" className="btn secondary small" disabled={busy || !row.driver_id} onClick={()=>setEditing({line:row.line_number,oldCep:row.cep,oldDriver:row.driver_id!,cep:row.cep,driver:row.driver_id!})}>Corrigir</button>}</td></tr>)}</tbody></table></div><div className="actions"><button className="btn secondary" type="button" disabled={busy || planPage===0} onClick={()=>void readPlan(viewPlan,planPage-1)}>Anterior</button><span>Página {planPage+1}</span><button className="btn secondary" type="button" disabled={busy || planRows.length<50} onClick={()=>void readPlan(viewPlan,planPage+1)}>Próxima</button></div>
              {routeEditing && <div className="panel"><h4>Revisar CEP da linha {routeEditing.line}</h4><p>Motoristas informados: {routeEditing.metadata.driverNames.join(', ') || 'nenhum'}</p><label>Rota <select value={routeEditing.route} onChange={e=>setRouteEditing({...routeEditing,route:e.target.value,driver:''})}><option value="">Selecione a rota</option>{routeEditing.metadata.routes.map(route=><option key={route} value={route}>{route}</option>)}</select></label><label>Responsável <select disabled={routeEditing.route.trim().toLowerCase()==='risco'} value={routeEditing.driver} onChange={e=>setRouteEditing({...routeEditing,driver:e.target.value})}><option value="">Pendente de vínculo</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option value={driver.id} key={driver.id}>{driver.name}</option>)}</select></label><div className="actions"><button className="btn primary" type="button" disabled={busy || !routeEditing.route} onClick={()=>void resolveRouteRow()}>Confirmar revisão</button><button className="btn secondary" type="button" disabled={busy} onClick={()=>setRouteEditing(null)}>Cancelar</button></div></div>}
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
