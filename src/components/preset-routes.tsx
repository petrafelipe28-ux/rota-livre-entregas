'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, ChevronRight, Pencil, RefreshCw } from 'lucide-react';
import type { Delivery, Profile, Route } from '@/lib/types';
import { suggestRoute } from '@/lib/driver-routes';
import { displayPlannedDate } from '@/lib/delivery-display';
import { displayCents, moneyCents, maxCargoCents } from '@/lib/driver-operation';
import { rpc } from '@/lib/supabase';
import DeliveryInformation from './delivery-information';

type Props = {
  driver: Profile;
  routes: Route[];
  deliveries: Delivery[];
  onOpenRoute: (route: Route) => void;
  onRefresh: () => Promise<void>;
  editable: boolean;
};
const PAGE_SIZE = 8;
function cents(value: number | null | undefined) {
  return value == null ? 0 : Math.round(Number(value) * 100);
}
export default function PresetRoutes({ driver, routes, deliveries, onOpenRoute, onRefresh, editable }: Props) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState<number | null>(null);
  const [limitVersion, setLimitVersion] = useState(0);
  const [limitInput, setLimitInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [revision, setRevision] = useState(0);
  const driverRoutes = useMemo(() => routes.filter(r => r.driver_id === driver.id)
    .sort((a,b) => a.planned_date.localeCompare(b.planned_date) || (a.origin_number ?? 0) - (b.origin_number ?? 0) || a.name.localeCompare(b.name)), [routes, driver.id]);
  const route = driverRoutes.find(r => r.id === selected);
  const routeDeliveries = useMemo(() => deliveries.filter(d => d.route_id === selected).sort((a,b) => a.position-b.position), [deliveries, selected]);
  const summaries = useMemo(() => driverRoutes.map(r => {
    const items = deliveries.filter(d => d.route_id === r.id);
    const total = items.reduce((sum,d) => sum + cents(d.invoice_amount), 0);
    const missing = items.filter(d => d.invoice_amount == null).length;
    return { route:r, items, total, missing };
  }), [driverRoutes, deliveries]);
  useEffect(() => {
    let live = true;
    rpc('get_driver_operation', {p_driver: driver.id}).then((data: {limit_cents?: number | null; limit_version?: number}) => {
      if (!live) return;
      setLimit(data.limit_cents == null ? null : Number(data.limit_cents));
      setLimitVersion(Number(data.limit_version ?? 0));
    }).catch(() => { if (live) setError('Não foi possível consultar o limite do motorista.'); });
    return () => { live = false; };
  }, [driver.id, revision]);
  async function saveLimit() {
    const parsed = limitInput.trim() ? moneyCents(limitInput.replace(',', '.')) : null;
    if (limitInput.trim() && (parsed === null || parsed < 0n || parsed > maxCargoCents)) {
      setError('Informe um limite válido em reais.'); return;
    }
    setSaving(true); setError('');
    try {
      await rpc('set_driver_cargo_limit', {p_driver:driver.id,p_version:limitVersion,p_limit_cents:parsed == null ? null : parsed.toString()});
      setLimitInput(''); setRevision(n=>n+1); setMessage('Limite atualizado.');
    } catch (e) {setError((e as Error).message);} finally {setSaving(false);}
  }
  async function nextDeparture(delivery: Delivery) {
    if (!route || !editable || delivery.status !== 'pending' || route.state !== 'planned') return;
    if (!window.confirm('Transferir o pedido para a próxima saída? A operação será registrada no histórico.')) return;
    setSaving(true); setError('');
    try {
      await rpc('move_delivery_to_next_departure', {p_delivery:delivery.id,p_source:route.id,p_version:route.version,p_reason:'Redistribuição por estouro do limite de carga'});
      await onRefresh(); setRevision(n=>n+1); setMessage('Pedido transferido para a saída seguinte.');
    } catch(e) {setError((e as Error).message);} finally {setSaving(false);}
  }
  const current = summaries.find(s=>s.route.id===selected);
  const departureTotal = current ? summaries.filter(s => s.route.planned_date === current.route.planned_date && s.route.departure_id === current.route.departure_id).reduce((sum,s)=>sum+s.total,0) : 0;
  const suggestions = route ? routeDeliveries.filter(d=>d.status==='pending').map(d=>({delivery:d, target:suggestRoute(route,d,routes,deliveries)})).filter(s=>s.target) : [];
  const totalPages = Math.max(1,Math.ceil(summaries.length/PAGE_SIZE));
  return <section className="panel" aria-label="Rotas predefinidas do motorista" style={{marginBottom:20}}>
    <div className="panel-heading">
      <div><h2>Rotas predefinidas</h2><p className="muted">{driver.name} · {driverRoutes.length} rotas vinculadas ao cadastro</p></div>
      <button type="button" className="btn secondary" onClick={()=>{setEditing(v=>!v);setSelected(null);setPage(0);}}>
        {editing ? <><ArrowLeft size={16}/> Fechar edição</> : <><Pencil size={16}/> {editable ? 'Editar rotas' : 'Consultar rotas'}</>}
      </button>
    </div>
    {error && <p className="notice warning" role="alert">{error}</p>}
    {message && <p className="notice success" role="status">{message}</p>}
    {editable && <div className="filterbar" style={{marginTop:12}}>
      <label className="filter-control">Limite de valor transportado (R$)
        <input aria-label="Limite financeiro do motorista" value={limitInput} onChange={e=>setLimitInput(e.target.value)} placeholder={limit == null ? 'Sem limite definido' : (limit/100).toFixed(2).replace('.',',')}/>
      </label>
      <button className="btn secondary" disabled={saving} onClick={()=>void saveLimit()}>Salvar limite</button>
    </div>}
    {limit != null && <p className="muted">Limite configurado: {displayCents(limit)} por saída. Valores sem NF não entram na soma e precisam de conferência.</p>}
    {editing && <>
      {route && <button className="btn secondary" style={{marginBottom:12}} onClick={()=>setSelected(null)}><ArrowLeft size={16}/> Todas as rotas</button>}
      {!route ? <>
        <div className="operation-driver-grid">
          {summaries.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(({route:r,items,total,missing})=><button type="button" className="route-option operation-driver-card" key={r.id} onClick={()=>setSelected(r.id)}>
            <strong>{r.name}</strong><span>{displayPlannedDate(r.planned_date)} · {items.length} pedidos</span>
            <span>{displayCents(total)} {missing ? '· '+missing+' sem valor de NF' : ''}</span>
            <span className="operation-driver-link">Ver pedidos <ChevronRight size={16}/></span>
          </button>)}
        </div>
        {!summaries.length && <p className="muted">Nenhuma rota cadastrada para este motorista.</p>}
        {totalPages>1 && <div className="actions"><button className="btn secondary" disabled={page===0} onClick={()=>setPage(n=>n-1)}>Anterior</button><span>Página {page+1} de {totalPages}</span><button className="btn secondary" disabled={page+1>=totalPages} onClick={()=>setPage(n=>n+1)}>Próxima</button></div>}
      </> : <>
        <div className="section-label"><h3>{route.name}</h3><button className="btn secondary" onClick={()=>onOpenRoute(route)}>Abrir edição completa</button></div>
        {current && <p className="muted">{routeDeliveries.length} pedidos · {displayCents(current.total)} em notas fiscais</p>}
        {current && limit != null && departureTotal > limit && <div className="notice warning" role="alert">
          <AlertTriangle size={18}/> Limite excedido em {displayCents(departureTotal-limit)}. Avalie redistribuir pedidos para outra rota com capacidade ou encaminhar para a próxima saída. A soma considera todas as rotas desta saída. A transferência só ocorre após confirmação.
        </div>}
        {suggestions.length > 0 && <div className="notice" role="status"><strong>Sugestões por proximidade geográfica</strong>{suggestions.slice(0,5).map(({delivery,target})=><p key={delivery.id}>Pedido {delivery.order_number || delivery.id}: avaliar {target!.name}. Confirme a capacidade e a disponibilidade antes de transferir.</p>)}</div>}
        {routeDeliveries.map(d=><article key={d.id} className="stop-card" style={{marginBottom:10,padding:12}}>
          <strong>{d.customer || 'Cliente não informado'}</strong>
          <p className="muted">Pedido {d.order_number || '—'} · NF {d.invoice_number || '—'} · {d.volumes ?? '—'} volumes · {d.weight ?? '—'} kg</p>
          <DeliveryInformation delivery={d}/>
          {editable && d.status==='pending' && route.state==='planned' && <div className="actions">
            <button className="btn secondary" onClick={()=>onOpenRoute(route)}>Trocar de rota</button>
            <button className="btn secondary" disabled={saving} onClick={()=>void nextDeparture(d)}>Enviar à próxima saída</button>
          </div>}
        </article>)}
        {!routeDeliveries.length && <p className="muted">Esta rota ainda não possui pedidos.</p>}
      </>}
    </>}
  </section>;
}
