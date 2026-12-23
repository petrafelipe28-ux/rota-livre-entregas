'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, ChevronRight, Map, Pencil, RefreshCw, Truck } from 'lucide-react';
import type { Delivery, Profile, Route } from '@/lib/types';
import { departureLabel } from '@/lib/delivery-departures';
import { displayPlannedDate } from '@/lib/delivery-display';
import { displayCents } from '@/lib/driver-operation';
import { rpc } from '@/lib/supabase';
import DeliveryInformation from './delivery-information';

type Props = {
  profile: Profile;
  routes: Route[];
  deliveries: Delivery[];
  onRefresh: () => Promise<void>;
  onOpenMap: (key: string) => void;
  departures: {id:string;driver_id:string;planned_date:string;number:number}[];
};
const PAGE_SIZE = 6;
const money = (n: number | null | undefined) => n == null ? 0 : Math.round(Number(n)*100);
export default function DriverEasyRoutes({profile,routes,deliveries,onRefresh,onOpenMap,departures}:Props) {
  const [expanded,setExpanded] = useState(false);
  const [routeId,setRouteId] = useState('');
  const [page,setPage] = useState(0);
  const [orderId,setOrderId] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [limit,setLimit] = useState<number|null>(null);
  const [limitKnown,setLimitKnown] = useState(false);
  const [reload,setReload] = useState(0);
  const mine = useMemo(()=>routes.filter(r=>r.driver_id===profile.id).sort((a,b)=>a.planned_date.localeCompare(b.planned_date) || (a.origin_number??0)-(b.origin_number??0) || a.name.localeCompare(b.name)),[routes,profile.id]);
  const summaries = useMemo(()=>mine.map((route,index)=>{
    const items=deliveries.filter(d=>d.route_id===route.id).sort((a,b)=>a.position-b.position);
    const departure=departures.find(d=>d.id===route.departure_id);
    return {route,index,items,departureNumber:departure?.number??1,total:items.reduce((s,d)=>s+money(d.invoice_amount),0),unknown:items.filter(d=>d.invoice_amount==null).length};
  }),[mine,deliveries,departures]);
  const chosen=summaries.find(s=>s.route.id===routeId);
  const selected=chosen?.items.find(d=>d.id===orderId);
  const departureTotal=chosen?summaries.filter(s=>s.route.planned_date===chosen.route.planned_date&&s.route.departure_id===chosen.route.departure_id).reduce((s,r)=>s+r.total,0):0;
  const pages=Math.max(1,Math.ceil(summaries.length/PAGE_SIZE));
  useEffect(()=>{
    let live=true;
    rpc('get_driver_operation',{p_driver:profile.id}).then((data:{limit_cents?:number|null})=>{
      if(live){setLimit(data.limit_cents==null?null:Number(data.limit_cents));setLimitKnown(true);}
    }).catch(()=>{if(live)setLimitKnown(false);});
    return ()=>{live=false;};
  },[profile.id,reload]);
  async function moveNext(delivery:Delivery){
    if(!chosen || busy || delivery.status!=='pending' || chosen.route.state!=='planned')return;
    if(!window.confirm('Deseja solicitar a transferência deste pedido para a próxima saída?'))return;
    setBusy(true);setError('');setMessage('');
    try{
      await rpc('move_delivery_to_next_departure',{
        p_delivery:delivery.id,p_source:chosen.route.id,p_version:chosen.route.version,
        p_reason:'Motorista solicitou redistribuição por limite de carga'
      });
      setOrderId('');setReload(v=>v+1);
      await onRefresh();
      setMessage('Solicitação registrada. Confira a saída seguinte ou aguarde aprovação do gestor.');
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível transferir o pedido.');}
    finally{setBusy(false);}
  }
  return <section className="panel" aria-label="Minhas rotas passo a passo" style={{marginBottom:20}}>
    <div className="panel-heading"><div><h2>Minhas rotas</h2><p className="muted">Veja suas rotas e pedidos de um jeito simples, passo a passo.</p></div>
      <button type="button" className="btn primary" onClick={()=>{setExpanded(v=>!v);setRouteId('');setOrderId('');setPage(0);}}>
        <Pencil size={17}/>{expanded?'Fechar rotas':'Ver e editar rotas'}
      </button>
    </div>
    {error&&<p role="alert" className="notice warning">{error}</p>}
    {message&&<p role="status" className="notice">{message}</p>}
    {!expanded&&<p className="muted">Você tem {mine.length} rota(s) vinculada(s). Toque em <strong>Ver e editar rotas</strong> para começar.</p>}
    {expanded&&!chosen&&<>
      <p><strong>Passo 1.</strong> Escolha a rota que deseja consultar.</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:12}}>
        {summaries.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(({route,index,items,departureNumber,total})=>
          <button type="button" className="btn secondary" key={route.id} onClick={()=>{setRouteId(route.id);setOrderId('');}}
            style={{display:'flex',flexDirection:'column',alignItems:'flex-start',textAlign:'left',gap:8,padding:16,height:'auto'}}>
            <strong>Rota {index+1} · {route.name}</strong>
            <span>{departureLabel(departureNumber)} · {displayPlannedDate(route.planned_date)}</span>
            <span>{items.length} pedidos · {displayCents(total)}</span>
            <span style={{display:'flex',alignItems:'center',gap:6}}>Abrir pedidos <ChevronRight size={16}/></span>
          </button>)}
      </div>
      {!summaries.length&&<p className="muted">Nenhuma rota atribuída a você no momento.</p>}
      {pages>1&&<div className="actions" style={{marginTop:12}}>
        <button className="btn secondary" disabled={page===0} onClick={()=>setPage(v=>v-1)}>Anterior</button>
        <span>Página {page+1} de {pages}</span>
        <button className="btn secondary" disabled={page===pages-1} onClick={()=>setPage(v=>v+1)}>Próxima</button>
      </div>}
    </>}
    {expanded&&chosen&&<>
      <button type="button" className="btn secondary" onClick={()=>{setRouteId('');setOrderId('');}}><ArrowLeft size={16}/> Voltar a todas as rotas</button>
      <h3 style={{marginTop:16}}>{chosen.route.name} · {departureLabel(chosen.departureNumber)}</h3>
      <p><strong>Passo 2.</strong> Toque no pedido para conferir endereço, nota fiscal e detalhes.</p>
      <p className="muted">{chosen.items.length} pedidos · {displayCents(chosen.total)} em notas fiscais.</p>
      {limitKnown&&limit!=null&&<p>Limite da saída: <strong>{displayCents(limit)}</strong> · Total das rotas desta saída: <strong>{displayCents(departureTotal)}</strong></p>}
      {limitKnown&&limit!=null&&departureTotal>limit&&<div className="notice warning" role="alert">
        <AlertTriangle size={18}/> <strong>Limite ultrapassado em {displayCents(departureTotal-limit)}.</strong>
        <p>Confira os pedidos e escolha “Próxima saída” nos pedidos pendentes. O gestor pode precisar aprovar a mudança.</p>
      </div>}
      {chosen.unknown>0&&<p className="muted">{chosen.unknown} pedido(s) sem valor de NF nesta rota: confirme o valor antes de avaliar a capacidade.</p>}
      {chosen.items.map((d,i)=><div key={d.id} style={{borderBottom:'1px solid var(--line, #ddd)',padding:'12px 0'}}>
        <button type="button" className="btn secondary" style={{width:'100%',display:'flex',justifyContent:'space-between',height:'auto',textAlign:'left',padding:12}}
          onClick={()=>setOrderId(v=>v===d.id?'':d.id)}>
          <span><strong>{i+1}. {d.customer||'Cliente sem nome'}</strong><span style={{display:'block',marginTop:4}}>Pedido {d.order_number||'—'} · NF {d.invoice_number||'—'}</span></span>
          <ChevronRight size={18}/>
        </button>
        {selected?.id===d.id&&<div style={{padding:12}}>
          <p><strong>Passo 3.</strong> Confira os dados e escolha o que fazer.</p>
          <DeliveryInformation delivery={d}/>
          <p className="muted">{d.volumes??'—'} volumes · {d.weight??'—'} kg · {d.invoice_amount==null?'NF sem valor':displayCents(money(d.invoice_amount))}</p>
          {d.status==='pending'&&chosen.route.state==='planned'&&<button type="button" className="btn secondary" disabled={busy} onClick={()=>void moveNext(d)}>
            <RefreshCw size={16}/> {busy?'Aguarde…':'Solicitar próxima saída'}
          </button>}
        </div>}
      </div>)}
      {!chosen.items.length&&<p className="muted">Nenhum pedido nesta rota.</p>}
      <p className="muted" style={{marginTop:14}}>Para mudar a sequência ou consultar o mapa, utilize as opções de saída logo abaixo.</p>
    </>}
  </section>;
}
