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
import { Busy } from './ui';
import { territorialImpediments, territorialImpedimentLabel } from '@/lib/territorial-impediments';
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
  const [tab,setTab]=useState<'overview'|'import'|'routes'|'drivers'|'availability'|'exceptions'|'consult'|'history'>('import');
  const [rows, setRows] = useState<RawRow[]>([]);
  const [routeRows,setRouteRows]=useState<RouteWorkbookRow[]>([]);
  const [confirmDuplicates,setConfirmDuplicates]=useState(false);
  const [nameResolutions,setNameResolutions]=useState<DriverNameResolution[]>([]);
  const [nameSelections,setNameSelections]=useState<Record<string,string>>({});
  const [mapping, setMapping] = useState<CepDriverMapping>({ cep: '', driver: '' });
  const [fileName, setFileName] = useState('');
  const [fileReady,setFileReady]=useState(false);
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
  const [conflict,setConflict]=useState<{line:number;route:string;metadata:RouteWorkbookRow}|null>(null);
  const [routeOptions,setRouteOptions]=useState<string[]>([]);
  const [savedId, setSavedId] = useState('');
  const [batchProgress,setBatchProgress]=useState<CepDriverProgress|null>(null);
  const [historyError, setHistoryError] = useState('');
  const [territorialMessage,setTerritorialMessage]=useState('');
  const [planOverview,setPlanOverview]=useState<{active:boolean;total:number;risk:number;conflicts:number;routes:{route:string;count:number}[]}|null>(null);
  const [planDrivers,setPlanDrivers]=useState<Array<{route_number:string;route_code:string;driver_name:string;priority:number;profile_id:string|null;driver_code:string|null;status:string}>>([]);
  const [cepFilter,setCepFilter]=useState('');
  const [routeFilter,setRouteFilter]=useState('');
  const [driverFilter,setDriverFilter]=useState('');
  const [statusFilter,setStatusFilter]=useState('');
  const [pendingCounts,setPendingCounts]=useState<Record<string,number>|null>(null);
  const [manageRoute,setManageRoute]=useState('');
  const [newResponsible,setNewResponsible]=useState('');
  const [newPriority,setNewPriority]=useState('');
  const [priorityEdits,setPriorityEdits]=useState<Record<string,string>>({});
  const hasImportedBase=fileReady || Boolean(viewPlan);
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
  const previewRouteDetails=useMemo(()=>{
    const details=new Map<string,{count:number;names:string[]}>();
    for(const row of routeRows) for(const route of row.routes) {
      const entry=details.get(route) ?? {count:0,names:[]};
      entry.count++;
      for(const name of row.routeDrivers[normalizeOperationalName(route).replace(/^0+(?=\d)/,'')] ?? [])
        if(!entry.names.includes(name)) entry.names.push(name);
      details.set(route,entry);
    }
    return details;
  },[routeRows]);
  const namesTotal=planOverview ? new Set(planDrivers.map(item=>normalizeOperationalName(item.driver_name))).size : namesByRoute.size;
  const linkedNames=planOverview
    ? new Set(planDrivers.filter(item=>item.profile_id && drivers.some(driver=>driver.id===item.profile_id && driver.active && driver.role==='driver')).map(item=>normalizeOperationalName(item.driver_name))).size
    : nameResolutions.length ? new Set(nameResolutions.filter(item=>item.profile_id && drivers.some(driver=>driver.id===item.profile_id && driver.active && driver.role==='driver')).map(item=>normalizeOperationalName(item.input_name))).size : routeSummary.found.length;
  const pendingNames=Math.max(0,namesTotal-linkedNames);
  const invalidTerritorialRows=routeRows.filter(row=>!/^\d{8}$/.test(row.cep) || row.cep==='00000000' || !row.routes.length).length;
  const fmt=(n:number)=>n.toLocaleString('pt-BR');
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

  async function readPlan(id:string,offset:number,openConsult=false) {
    setError('');setBusy(true);
    try {
      // O catálogo identifica o tipo do plano antes de consultar os registros.
      // Uma falha de pesquisa nunca deve cair em uma consulta sem filtros.
      const overview=await rpc('territorial_plan_overview',{p_id:id}) as NonNullable<typeof planOverview>;
      if(!overview || typeof overview.total!=='number' || !Array.isArray(overview.routes)) throw new Error('Não foi possível identificar o tipo de planejamento.');
      const territorial=overview.total>0;
      const samePlan=id===viewPlan;
      const result=territorial
        ? await rpc('search_territorial_ceps',{p_id:id,p_offset:offset*50,p_cep:samePlan ? cepFilter.replace(/\D/g,'') : '',p_route:samePlan ? routeFilter : '',p_driver:samePlan ? driverFilter || null : null,p_status:samePlan ? statusFilter : ''})
        : await rpc('read_cep_route_plan',{p_id:id,p_offset:offset*50});
      if(!Array.isArray(result)) throw new Error('Resposta inválida do banco.');
      if(territorial) {
        const [options,people]=await Promise.all([rpc('list_cep_route_options',{p_id:id}),rpc('list_territorial_route_drivers',{p_id:id})]);
        if(!Array.isArray(options) || !Array.isArray(people)) throw new Error('Não foi possível consultar as rotas e os responsáveis.');
        setRouteOptions(options.map(item=>item.route));
        setPlanOverview(overview);
        const loadedPeople=people as typeof planDrivers;
        setPlanDrivers(loadedPeople);
        setNameResolutions([...new Map(loadedPeople.map(person=>[normalizeOperationalName(person.driver_name),{input_name:person.driver_name,profile_id:person.profile_id,driver_code:person.driver_code,status:person.status} as DriverNameResolution])).values()]);
      } else {
        setRouteOptions([]);setPlanOverview(null);setPlanDrivers([]);setNameResolutions([]);
      }
      if(!samePlan) {
        setCepFilter('');setRouteFilter('');setDriverFilter('');setStatusFilter('');
        setManageRoute('');setPriorityEdits({});
      }
      setPlanRows(result);setViewPlan(id);setPlanPage(offset);setEditing(null);
      if(openConsult) setTab('consult');
    } catch(reason) {
      setPlanRows([]);
      if(id!==viewPlan) {setViewPlan('');setPlanOverview(null);setPlanDrivers([]);setRouteOptions([]);setNameResolutions([]);}
      setError(reason instanceof Error ? reason.message : 'Não foi possível consultar o planejamento. Os resultados não foram substituídos por uma consulta legada.');
    }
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

  async function loadPendingOrders() {
    setBusy(true);setError('');
    try {
      const ids:string[]=[];
      for(let offset=0;;offset+=500) {
        const result=await db().from('distribution_batches').select('id').is('approved_at',null).order('id').range(offset,offset+499);
        if(result.error) throw result.error;
        ids.push(...result.data.map(row=>row.id));
        if(result.data.length<500) break;
      }
      const counts:Record<string,number>={};
      for(let start=0;start<ids.length;start+=100) for(let offset=0;;offset+=500) {
        const result=await db().from('distribution_items').select('id,decision').in('batch_id',ids.slice(start,start+100)).order('id').range(offset,offset+499);
        if(result.error) throw result.error;
        for(const row of result.data) {
          const decision=row.decision as {driver_id?:string;reason?:string;impediments?:unknown};
          if(!decision?.driver_id) for(const reason of territorialImpediments(decision ?? {})) counts[reason]=(counts[reason] ?? 0)+1;
        }
        if(result.data.length<500) break;
      }
      setPendingCounts(counts);
    } catch {setError('Não foi possível consultar os pedidos pendentes.');setPendingCounts(null);}
    finally {setBusy(false);}
  }

  async function resolveConflict() {
    if(!conflict || !conflict.route) return;
    setBusy(true);setError('');
    try {
      await rpc('resolve_territorial_route_conflict',{p_id:viewPlan,p_line:conflict.line,p_route:conflict.route,p_old:conflict.metadata});
      setConflict(null);
      await readPlan(viewPlan,planPage);
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível revisar o conflito.');}
    finally {setBusy(false);}
  }

  async function manageRouteDriver(route:string,name:string,profile:string|null,expected:number|null,priority:number|null) {
    if(!viewPlan || busy) return;
    setBusy(true);setError('');
    try {
      await rpc('manage_territorial_route_driver',{p_id:viewPlan,p_route:route,p_name:name,p_profile:profile,p_expected:expected,p_priority:priority});
      setNewResponsible('');setNewPriority('');
      await readPlan(viewPlan,planPage);
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível atualizar a rota.');}
    finally {setBusy(false);}
  }

  async function bindDriverName(name:string) {
    const profile=nameSelections[normalizeOperationalName(name)];
    if(!profile) return;
    setBusy(true);setError('');
    try {
      const resolution=nameResolutions.find(item=>normalizeOperationalName(item.input_name)===normalizeOperationalName(name));
      if(resolution?.status==='inactive') await rpc('rebind_inactive_territorial_driver_name',{p_name:name,p_profile:profile});
      else await rpc('bind_territorial_driver_name',{p_name:name,p_profile:profile,p_expected:null});
      const selectedPlan=viewPlan || savedId;
      if(selectedPlan) await rpc('refresh_single_driver_territorial_plan',{p_id:selectedPlan});
      await refreshDriverNames(viewPlan ? [...new Set(planDrivers.map(item=>item.driver_name))] : [...namesByRoute.values()].map(item=>item.name));
      if(viewPlan) await readPlan(viewPlan,planPage);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Não foi possível vincular o motorista.');}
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
      setPlanOverview(current=>current ? {...current,active:true} : current);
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
        await rpc('refresh_single_driver_territorial_plan',{p_id:id});
      } catch {
        await refreshHistory();
        throw new Error('Planejamento salvo, mas há vínculos por conferir. Consulte o histórico antes de tentar novamente.');
      }
      await refreshHistory();
      await readPlan(id,0);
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
    setFileReady(false);
    setTab('import');
    setFileName('');
    setSavedId('');
    setViewPlan('');setPlanOverview(null);setPlanDrivers([]);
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
        if(!demo) {
          const names=[...new Map(parsed.routeRows.flatMap(row=>row.driverNames).map(name=>[normalizeOperationalName(name),name])).values()];
          await refreshDriverNames(names);
        }
        setRouteRows(parsed.routeRows);setFileName(file.name);setFileReady(true);
        setTab('overview');
        return;
      }
      if (!records.length) throw new Error('A planilha não possui linhas de dados.');
      setRows(records);
      setMapping(suggestCepDriverMapping(Object.keys(records[0])));
      setFileName(file.name);setFileReady(true);
      setTab('overview');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível ler a planilha.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="import-page" aria-label="Central de Gestão Territorial">
      <div className="section-heading">
        <div>
          <h2>Central de Gestão Territorial</h2>
          <p>Organize bases, rotas, motoristas e exceções da operação.</p>
        </div>
        <button className="btn secondary" type="button"
          onClick={() => downloadCsv(cepDriverTemplateCsv, 'modelo-cep-motorista.csv')}>
          <Download size={17} /> Baixar modelo CSV
        </button>
      </div>
      <div className="territorial-workspace">
      <div className="territorial-workspace-heading"><h3>Importação territorial</h3><p className="muted">Importe a planilha para organizar a base e seus responsáveis.</p></div>
      {hasImportedBase && <nav className="territorial-import-subtabs" aria-label="Navegação territorial">{([
        ['import','Selecionar arquivo'],['overview','Visão geral'],['routes','Rotas'],['drivers','Vínculos'],['availability','Disponibilidade'],['exceptions','Pendências'],['consult','Consulta de CEPs'],['history','Histórico']
      ] as const).map(([id,label])=><button key={id} type="button" aria-pressed={tab===id} disabled={busy} onClick={()=>setTab(id)}>{label}</button>)}</nav>}
      {!hasImportedBase && !demo && <div className="territorial-saved-entry"><button className="btn secondary small" type="button" disabled={busy} onClick={()=>setTab(tab==='history'?'import':'history')}>{tab==='history'?'Voltar à importação':'Abrir base salva'}</button></div>}
      {error && <p role="alert" className="notice error">{error}</p>}
      {busy && <div className="territorial-loading" role="status"><Busy /></div>}
      {tab==='overview' && <div className="panel territorial-overview">
        <header className="territorial-overview-header">
          <div><h3>Visão geral da importação</h3><p>Confira o que foi reconhecido e o que falta para usar a base.</p></div>
          <span className="territorial-state" data-active={Boolean(planOverview?.active)}>{planOverview?.active ? 'Base ativa' : viewPlan || savedId ? 'Base gravada' : 'Prévia · não gravada'}</span>
        </header>
        {(routeRows.length>0 || planOverview) ? <>
          <div className="territorial-kpis">
            <div><span>CEPs na base</span><strong>{fmt(planOverview?.total ?? routeRows.length)}</strong><small>{!planOverview && invalidTerritorialRows>0 ? 'Inclui registros para corrigir' : 'Registros consolidados'}</small></div>
            <div><span>Rotas identificadas</span><strong>{fmt(planOverview?.routes.length ?? previewRoutes.length)}</strong><small>Regiões de entrega</small></div>
            <div><span>Nomes informados</span><strong>{fmt(namesTotal)}</strong><small>Responsáveis da planilha ou base</small></div>
            <div><span>Vínculos reconhecidos</span><strong>{fmt(linkedNames)} <small> / {fmt(namesTotal)}</small></strong><small>Cadastros ativos associados</small></div>
          </div>
          <div className="territorial-next">
            <div><h4>{namesTotal===0 ? 'Confira as rotas sem responsáveis' : pendingNames>0 ? 'O que falta: vincular motoristas' : 'Confira os responsáveis das rotas'}</h4><p>{namesTotal===0 ? 'Não há responsáveis informados nesta base. Confira as rotas e inclua motoristas cadastrados antes de distribuir pedidos.' : pendingNames>0 ? `${fmt(pendingNames)} nome(s) ainda não possuem vínculo ativo. Cadastre os motoristas manualmente na área Motoristas e associe cada nome uma única vez.` : 'Os nomes informados foram reconhecidos. Confira os responsáveis por rota antes da operação.'}</p></div>
            <button type="button" className="btn primary" disabled={busy} onClick={()=>setTab(pendingNames>0?'drivers':'routes')}>{pendingNames>0?'Conferir vínculos':'Conferir rotas'}</button>
          </div>
          <div className="territorial-overview-detail"><span>{fmt(planOverview?.risk ?? routeSummary.risk)} CEP(s) RISCO · bloqueados para revisão</span><span>{fmt(planOverview?.conflicts ?? routeSummary.conflicts)} conflito(s) de rota</span><button className="text-btn" type="button" onClick={()=>setTab('exceptions')}>Ver pendências</button></div>
        </> : <div className="territorial-kpis"><div><span>Registros lidos</span><strong>{fmt(rows.length || planRows.length)}</strong><small>{viewPlan?'Registros nesta página':'Confira a associação das colunas'}</small></div></div>}
        <p className="territorial-overview-note">{planOverview?.active?'Base ativa para novas distribuições. A atribuição de pedidos depende de disponibilidade, capacidade e aprovação do gestor.':viewPlan||savedId?'A base foi gravada. Ative-a para que possa ser utilizada nas novas distribuições.':'A análise do arquivo não grava dados. Você pode salvar o planejamento e concluir os vínculos depois.'}</p>
        <div className="actions">{planOverview && !planOverview.active && <button type="button" className="btn primary" disabled={busy} onClick={()=>void activateTerritorialBase(viewPlan)}>Ativar base territorial</button>}{savedId && !planOverview && !demo && <button type="button" className="btn secondary" disabled={busy} onClick={()=>setTab('history')}>Abrir planejamento salvo</button>}<button className="btn secondary" type="button" onClick={()=>setTab('import')}>Selecionar outro arquivo</button></div>
      </div>}
      {tab==='availability' && (demo ? <p className="notice info">A disponibilidade é configurada pelo gestor no ambiente autenticado.</p> : <TerritorialDriverDay drivers={drivers} />)}
      {tab==='routes' && <div className="panel"><h3>Rotas territoriais</h3><p>Os responsáveis são resolvidos pelo nome vinculado. Uma rota pode ter vários motoristas.</p>{!routeRows.length && !planOverview && <p>Analise uma planilha ou consulte uma base no histórico.</p>}<div className="table-wrap"><table><thead><tr><th>Código</th><th>Rota</th><th>CEPs</th><th>Responsáveis e prioridade</th><th>Situação</th></tr></thead><tbody>{(planOverview?.routes ?? previewRoutes.map(route=>({route,count:previewRouteDetails.get(route)?.count ?? 0}))).map(({route,count})=>{const people=planDrivers.filter(item=>item.route_number===route);const names=planOverview ? people.map(item=>item.driver_name+' ('+item.priority+')') : (previewRouteDetails.get(route)?.names ?? []).map((name,index)=>name+' ('+(index+1)+')');return <tr key={route}><td>RT-{route.padStart(3,'0')}</td><td>{route}</td><td>{count}</td><td>{names.join(', ') || 'Sem responsáveis'} <button className="btn secondary small" type="button" onClick={()=>viewPlan ? setManageRoute(route) : setTab('drivers')}>Gerenciar responsáveis</button></td><td>{people.length ? people.some(item=>!item.profile_id) ? 'Há nomes pendentes' : 'Vínculos reconhecidos' : planOverview ? 'Sem responsáveis' : 'Confira vínculos e disponibilidade'}</td></tr>})}</tbody></table></div>{manageRoute && viewPlan && <div className="panel"><h4>Responsáveis da rota {manageRoute}</h4><p>Altere a prioridade, remova ou inclua um motorista cadastrado. A alteração será usada em novas distribuições.</p>{planDrivers.filter(item=>item.route_number===manageRoute).map(item=>{const key=item.route_number+':'+normalizeOperationalName(item.driver_name);return <div className="territorial-driver-row" key={key}><strong>{item.driver_name}</strong> · {item.driver_code ?? 'Vínculo pendente'} <label>Prioridade <input aria-label={'Prioridade de '+item.driver_name} type="number" min="1" max="1000000" value={priorityEdits[key] ?? item.priority} onChange={event=>setPriorityEdits(current=>({...current,[key]:event.target.value}))}/></label><button type="button" className="btn secondary small" disabled={busy || !item.profile_id || !priorityEdits[key] || Number(priorityEdits[key])===item.priority} onClick={()=>void manageRouteDriver(manageRoute,item.driver_name,item.profile_id,item.priority,Number(priorityEdits[key]))}>Salvar prioridade</button><button type="button" className="btn secondary small" disabled={busy} onClick={()=>{if(window.confirm('Remover este responsável da rota?')) void manageRouteDriver(manageRoute,item.driver_name,item.profile_id,item.priority,null);}}>Remover</button></div>})}<div className="territorial-filters"><label className="field"><span>Motorista cadastrado</span><select value={newResponsible} onChange={event=>setNewResponsible(event.target.value)}><option value="">Selecione</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label><label className="field"><span>Prioridade</span><input type="number" min="1" max="1000000" value={newPriority} onChange={event=>setNewPriority(event.target.value)}/></label><button type="button" className="btn primary" disabled={busy || !newResponsible || !newPriority} onClick={()=>{const driver=drivers.find(item=>item.id===newResponsible);if(driver) void manageRouteDriver(manageRoute,driver.name,driver.id,null,Number(newPriority));}}>Incluir responsável</button></div></div>}</div>}
      {tab==='exceptions' && <div className="panel"><h3>Pendências e exceções</h3>{!routeRows.length && !planOverview ? <p>Analise uma planilha ou consulte uma base no histórico.</p> : <div className="preview-stats"><span>{planOverview?.risk ?? routeSummary.risk} CEPs RISCO</span><span>{planOverview?.conflicts ?? routeSummary.conflicts} conflitos territoriais</span><span>{routeRows.filter(row=>row.errors.some(error=>error.includes('inválido'))).length} CEPs inválidos na análise</span><span>{demo ? routeSummary.missing.length+routeSummary.ambiguous.length : nameResolutions.filter(item=>!item.profile_id).length} nomes sem vínculo</span></div>}<p>Pedidos sem capacidade, disponibilidade ou limite financeiro suficiente permanecem em revisão na distribuição.</p>{!demo && <><button type="button" className="btn secondary" disabled={busy} onClick={()=>void loadPendingOrders()}>Consultar pedidos pendentes</button>{pendingCounts && <div role="status">{Object.keys(pendingCounts).length===0 ? <p>Nenhum pedido pendente nos lotes em revisão.</p> : Object.entries(pendingCounts).map(([reason,count])=><p key={reason}>{count} pedido(s) · {territorialImpedimentLabel(reason)}</p>)}<small>Um pedido pode ter mais de um impedimento; as contagens não devem ser somadas como total de pedidos. Para detalhes e correções, abra Pendências de distribuição.</small></div>}</>}</div>}
      <div hidden={tab!=='import'} className="panel import-card">
        <h3>Selecionar arquivo</h3>
        <div>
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
        </div>
        </div>
        <div hidden={tab!=='overview' || (!routeRows.length && !rows.length)} className="territorial-import-review panel import-card">
        {routeRows.length>0 && <>
          <div className="territorial-review-heading"><h3>Conferência do arquivo</h3><span>Importação territorial</span></div>
          <div className="file-summary"><FileSpreadsheet size={24}/><div><strong>{fileName}</strong><small>{fmt(routeRows.length)} registros após consolidação</small></div></div>
          <div className="territorial-facts" role="status">
            <div><strong>{fmt(routeSummary.read)}</strong><span>Linhas lidas</span><small>Registros da planilha original</small></div>
            <div><strong>{fmt(routeSummary.duplicates)}</strong><span>Linhas repetidas</span><small>Consolidadas sem duplicar CEPs</small></div>
            <div><strong>{fmt(invalidTerritorialRows)}</strong><span>Registros inválidos</span><small>Precisam de correção antes de gravar</small></div>
          </div>
          {pendingNames>0 && <details className="territorial-name-details"><summary>{fmt(pendingNames)} nome(s) aguardando vínculo</summary><p>{(nameResolutions.length ? nameResolutions.filter(item=>!item.profile_id).map(item=>item.input_name) : [...routeSummary.missing,...routeSummary.ambiguous]).join(', ') || 'Consulte os vínculos da base.'}</p></details>}
          <div className="territorial-save-box">
            <h4>Gravação da base</h4>
            {routeSummary.duplicates>0 && <label className="territorial-confirm"><input type="checkbox" checked={confirmDuplicates} onChange={event=>setConfirmDuplicates(event.target.checked)}/> <span>Confirmo a consolidação das linhas repetidas, preservando os números das linhas e as divergências para revisão.</span></label>}
            <p>Os CEPs RISCO e conflitos continuam bloqueados para distribuição automática. Rotas compartilhadas mantêm todos os responsáveis.</p>
            {!demo && <button type="button" className="btn primary" disabled={busy || !!savedId || !routeSavingEnabled || (routeSummary.duplicates>0 && !confirmDuplicates) || invalidTerritorialRows>0} onClick={()=>void saveRoutePlan()}>{savedId ? 'Planejamento salvo' : busy ? 'Salvando…' : 'Salvar planejamento pendente'}</button>}
            {demo && <p className="muted">Demonstração: nenhuma informação será gravada.</p>}
            {!demo && !routeSavingEnabled && <p className="notice info">A gravação deste formato ainda não está habilitada neste ambiente. A prévia não grava dados.</p>}
          {batchProgress && <div role="status"><progress aria-label="Registros confirmados pelo banco" value={batchProgress.confirmed} max={batchProgress.total}/><p>{batchProgress.confirmed} de {batchProgress.total} registros confirmados pelo banco.</p></div>}
          {savedId && <p role="status" className="notice info">Base gravada e confirmada no banco. A ativação é uma etapa separada no histórico.</p>}</div>
        </>}
        <div>{rows.length > 0 && (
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
                setRows([]); setMapping({ cep: '', driver: '' }); setFileName(''); setFileReady(false); setError(''); setSavedId(''); setViewPlan(''); setPlanOverview(null); setTab('import');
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
        </div>
      {tab==='drivers' && <div className="panel"><h3>Vínculos de motoristas</h3>{!routeRows.length && !planDrivers.length ? <p>Analise uma planilha ou consulte uma base no histórico para identificar os nomes.</p> : <>{nameResolutions.map(result=>{const key=normalizeOperationalName(result.input_name);return <div key={key} className="territorial-driver-row"><strong>{result.input_name}</strong> · {result.driver_code ?? 'Pendente'} {['missing','ambiguous','inactive'].includes(result.status) && <><select aria-label={'Cadastro para '+result.input_name} value={nameSelections[key] ?? ''} onChange={event=>setNameSelections(current=>({...current,[key]:event.target.value}))}><option value="">Selecione um cadastro</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option key={driver.id} value={driver.id}>{driver.name}</option>)}</select><button type="button" className="btn secondary small" disabled={busy || !nameSelections[key]} onClick={()=>void bindDriverName(result.input_name)}>Vincular nome</button></>}</div>})}{!nameResolutions.length && planDrivers.map(item=><p key={item.route_number+item.driver_name}>{item.driver_name} · rota {item.route_number} · {item.driver_code ?? 'Pendente'}</p>)}</>}</div>}
      {!demo && (tab==='history' || tab==='consult') && (
        <div className="panel import-card">
          {batchesEnabled && <><h3>Planejamentos em lotes</h3>
            {territorialMessage && <p role="status">{territorialMessage}</p>}
            {batchHistory.length===0 && <p>Nenhum planejamento em lotes encontrado.</p>}
            {batchHistory.map(item=><p key={item.id}>{item.filename} · {item.confirmed}/{item.total} confirmados · {new Date(item.created_at).toLocaleString('pt-BR')} <button className="btn secondary small" type="button" disabled={busy} onClick={()=>void readPlan(item.id,0,true)}>Consultar</button></p>)}
            {viewPlan && <>{planOverview ? <><p>{planOverview?.active ? 'Base territorial ativa' : 'Base territorial gravada; ainda não está ativa'}</p><button className="btn primary" type="button" disabled={busy || planOverview?.active} onClick={()=>void activateTerritorialBase(viewPlan)}>Ativar base territorial</button></> : <details><summary>Planejamento legado</summary><p>Esta ação ativa a cobertura legada, independente da base territorial.</p><button className="btn secondary" type="button" disabled={busy} onClick={()=>void activatePlan(viewPlan)}>Usar cobertura legada</button></details>}{planOverview && <div className="territorial-filters"><label className="field"><span>Buscar CEP</span><input inputMode="numeric" value={cepFilter} onChange={event=>setCepFilter(event.target.value.replace(/\D/g,'').slice(0,8))}/></label><label className="field"><span>Rota</span><select value={routeFilter} onChange={event=>setRouteFilter(event.target.value)}><option value="">Todas</option>{routeOptions.map(route=><option key={route} value={route}>{route}</option>)}</select></label><label className="field"><span>Motorista</span><select value={driverFilter} onChange={event=>setDriverFilter(event.target.value)}><option value="">Todos</option>{drivers.filter(driver=>driver.active && driver.role==='driver').map(driver=><option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label><label className="field"><span>Situação</span><select value={statusFilter} onChange={event=>setStatusFilter(event.target.value)}><option value="">Todas</option><option value="risk">RISCO</option><option value="conflict">Conflito</option><option value="unlinked">Sem motorista reconhecido</option><option value="normal">Rota única sem RISCO</option></select></label><button type="button" className="btn secondary" disabled={busy} onClick={()=>void readPlan(viewPlan,0)}>Pesquisar</button></div>}<div className="table-wrap"><table><thead><tr><th>Linha</th><th>CEP</th><th>Rota / nomes informados</th><th>Responsável</th><th>Ação</th></tr></thead><tbody>{planRows.map(row=><tr key={row.line_number}><td>{row.line_number}</td><td>{row.cep}</td><td>{row.route_metadata ? `${row.route_metadata.routes.join(', ')} · ${row.route_metadata.driverNames.join(', ')}` : '—'}</td><td>{row.route_metadata ? (row.route_metadata.risk ? 'RISCO' : row.route_metadata.routes.length>1 ? 'Conflito' : 'Consulte os vínculos da rota') : row.driver_name ?? 'Pendente'}</td><td>{row.route_metadata ? (row.route_metadata.routes.length>1 && !row.route_metadata.risk ? <button type="button" className="btn secondary small" disabled={busy} onClick={()=>setConflict({line:row.line_number,route:'',metadata:row.route_metadata!})}>Revisar conflito</button> : '—') : <button type="button" className="btn secondary small" disabled={busy || !row.driver_id} onClick={()=>setEditing({line:row.line_number,oldCep:row.cep,oldDriver:row.driver_id!,cep:row.cep,driver:row.driver_id!})}>Corrigir</button>}</td></tr>)}</tbody></table></div><div className="actions"><button className="btn secondary" type="button" disabled={busy || planPage===0} onClick={()=>void readPlan(viewPlan,planPage-1)}>Anterior</button><span>Página {planPage+1}</span><button className="btn secondary" type="button" disabled={busy || planRows.length<50} onClick={()=>void readPlan(viewPlan,planPage+1)}>Próxima</button></div>
              {conflict && <div className="panel"><h4>Revisar conflito territorial</h4><p>Escolha uma das rotas informadas. A escolha será usada pelo motor de distribuição e registrada no histórico.</p><label className="field"><span>Rota para o CEP</span><select value={conflict.route} onChange={event=>setConflict({...conflict,route:event.target.value})}><option value="">Selecione</option>{conflict.metadata.routes.map(route=><option key={route} value={route}>{route}</option>)}</select></label><div className="actions"><button className="btn primary" type="button" disabled={busy || !conflict.route} onClick={()=>void resolveConflict()}>Confirmar rota</button><button className="btn secondary" type="button" onClick={()=>setConflict(null)}>Cancelar</button></div></div>}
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
      </div>
    </section>
  );
}
