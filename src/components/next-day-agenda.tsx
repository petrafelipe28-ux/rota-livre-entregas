'use client';
import {useEffect,useMemo,useState} from 'react';
import type {DepartureGroup} from '@/lib/delivery-departures';
import {nextCalendarDay} from '@/lib/next-calendar-day';
import {rpc} from '@/lib/supabase';
import {Modal} from './ui';

type Unit = {route_id:string;unit_id:string;unit_name:string};
export default function NextDayAgenda({groups,driverId,driverName,date,onRefresh,notify}:{groups:DepartureGroup[];driverId:string;driverName:string;date:string;onRefresh:()=>Promise<void>;notify:(message:string)=>void}) {
  const relevant=useMemo(()=>groups.filter(g=>g.driverId===driverId&&g.date===date&&g.number<=3).sort((a,b)=>a.number-b.number),[groups,driverId,date]);
  const entries=useMemo(()=>relevant.flatMap(g=>g.entries.filter(e=>e.delivery.status==='pending').map(e=>({...e,number:g.number}))),[relevant]);
  const [selected,setSelected]=useState<string[]>(()=>entries.filter(e=>e.number===3).map(e=>e.delivery.id));
  const [units,setUnits]=useState<Unit[]>([]),[loading,setLoading]=useState(false),[confirm,setConfirm]=useState(false),[error,setError]=useState('');
  const [available,setAvailable]=useState<{id:string;name:string}[]>([]),[unitChoice,setUnitChoice]=useState(''),[unitName,setUnitName]=useState('');
  const chosen=entries.filter(e=>selected.includes(e.delivery.id));
  const routeIds=useMemo(()=>[...new Set(entries.map(e=>e.route.id))],[entries]);
  useEffect(()=>{let current=true; Promise.all([rpc('get_next_day_route_units',{p_routes:routeIds}),rpc('list_operational_units',{})]).then(([value,list])=>{if(current){setUnits(value as Unit[]);setAvailable(list as {id:string;name:string}[]);}}).catch(()=>{if(current)setError('Não foi possível consultar as unidades operacionais.');});return()=>{current=false;};},[routeIds]);
  const unitIds=[...new Set(chosen.map(e=>units.find(u=>u.route_id===e.route.id)?.unit_id))];
  const valid=chosen.length>0 && unitIds.length===1 && !!unitIds[0] && new Set(chosen.map(e=>e.delivery.id)).size===chosen.length;
  async function create(){
    if(!valid||loading)return;
    setLoading(true);setError('');
    try{
      await rpc('create_next_day_selected_routes',{p_driver:driverId,p_source_date:date,p_unit:unitIds[0],p_ids:chosen.map(e=>e.delivery.id),p_versions:Object.fromEntries(chosen.map(e=>[e.route.id,e.route.version]))});
      setConfirm(false);setSelected([]);await onRefresh();notify('Rota do próximo dia criada.');
    }catch(problem){setError((problem as Error).message);}finally{setLoading(false);}
  }
  async function assignUnit(){
    const missing=chosen.filter(e=>!units.some(u=>u.route_id===e.route.id));
    const routeList=[...new Set(missing.map(e=>e.route.id))];
    if(!routeList.length||loading||(!unitChoice&&!unitName.trim()))return;
    if(!window.confirm(`Confirma vincular ${routeList.length} rota(s) à unidade indicada?`))return;
    setLoading(true);setError('');
    try{await rpc('assign_next_day_unit',{p_unit:unitChoice||null,p_name:unitChoice?null:unitName.trim(),p_routes:routeList,p_versions:Object.fromEntries(missing.map(e=>[e.route.id,e.route.version]))});await onRefresh();notify('Unidade vinculada às rotas.');}
    catch(problem){setError((problem as Error).message);}finally{setLoading(false);}
  }
  if(!date)return null;
  return <section className="panel" aria-label="Agenda do motorista">
    <h3>Agenda do motorista</h3><p><strong>Motorista:</strong> {driverName}</p>
    <h4>Rotas restantes após a 3ª saída</h4><p>Sequência salva</p>
    {entries.length===0?<p>Não há entregas pendentes disponíveis.</p>:<ul>{entries.map(({delivery,number},index)=><li key={delivery.id}>
      <label><input type="checkbox" checked={selected.includes(delivery.id)} disabled={number===3} onChange={e=>setSelected(current=>e.target.checked?[...current,delivery.id]:current.filter(id=>id!==delivery.id))}/>{' '}
      {index+1}. {delivery.customer} · Pedido {delivery.order_number || '—'} · {delivery.address} · {number}ª saída</label>
    </li>)}</ul>}
    <p><strong>Total de entregas selecionadas:</strong> {chosen.length}</p><p><strong>Próxima rota:</strong> {nextCalendarDay(date)}</p>
    {!valid&&chosen.length>0&&<p role="status">As rotas selecionadas precisam pertencer a uma mesma unidade operacional cadastrada.</p>}
    {chosen.some(e=>!units.some(u=>u.route_id===e.route.id))&&<div><label>Unidade operacional <select value={unitChoice} onChange={e=>setUnitChoice(e.target.value)}><option value="">Cadastrar unidade</option>{available.map(u=><option value={u.id} key={u.id}>{u.name}</option>)}</select></label>{!unitChoice&&<label>Nome da unidade <input value={unitName} maxLength={150} onChange={e=>setUnitName(e.target.value)}/></label>}<button type="button" className="btn secondary" disabled={loading||(!unitChoice&&!unitName.trim())} onClick={()=>void assignUnit()}>Vincular unidade às rotas selecionadas</button></div>}
    {error&&<p className="notice error" role="alert">{error}</p>}
    <button type="button" className="btn primary" disabled={!valid||loading} onClick={()=>setConfirm(true)}>Criar rota do próximo dia</button>
    {confirm&&<Modal title="Confirmar criação da rota" onClose={()=>{if(!loading)setConfirm(false);}}><p>Confirma a criação para {nextCalendarDay(date)} com {chosen.length} entregas na sequência salva?</p><ul>{chosen.map(e=><li key={e.delivery.id}>{e.delivery.customer} · {e.delivery.address} · {e.number}ª saída</li>)}</ul><div className="actions"><button type="button" className="btn secondary" onClick={()=>setConfirm(false)} disabled={loading}>Cancelar</button><button type="button" className="btn primary" onClick={()=>void create()} disabled={loading}>{loading?'Criando…':'Confirmar criação'}</button></div></Modal>}
  </section>;
}
