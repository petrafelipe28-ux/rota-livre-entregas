'use client';

import { useState } from 'react';
import { rpc } from '@/lib/supabase';
import type { Profile } from '@/lib/types';

type Settings = { available:boolean; max_volumes:number|null; max_weight:number|null; revision:number };

export default function TerritorialDriverDay({drivers}:{drivers:Profile[]}) {
  const [driver,setDriver]=useState('');
  const [date,setDate]=useState('');
  const [loaded,setLoaded]=useState('');
  const [revision,setRevision]=useState(0);
  const [available,setAvailable]=useState(false);
  const [volumes,setVolumes]=useState('');
  const [weight,setWeight]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const key=`${driver}:${date}`;

  async function load() {
    if(!driver || !date) return;
    setBusy(true);setError('');setMessage('');setLoaded('');
    try {
      const result=await rpc('get_territorial_driver_day',{p_driver:driver,p_date:date});
      if(!Array.isArray(result) || result.length>1) throw new Error('Resposta inválida do banco.');
      const row=result[0] as Settings | undefined;
      setRevision(row?.revision ?? 0);setAvailable(row?.available ?? false);
      setVolumes(row?.max_volumes == null ? '' : String(row.max_volumes));
      setWeight(row?.max_weight == null ? '' : String(row.max_weight));
      setLoaded(key);
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível consultar a disponibilidade.');}
    finally {setBusy(false);}
  }
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(loaded!==key || busy) return;
    setBusy(true);setError('');setMessage('');
    try {
      const next=await rpc('set_territorial_driver_day',{p_driver:driver,p_date:date,p_revision:revision,p_available:available,
        p_max_volumes:volumes==='' ? null : Number(volumes),p_max_weight:weight==='' ? null : Number(weight)});
      if(typeof next!=='number' || !Number.isInteger(next)) throw new Error('O banco não confirmou a atualização.');
      setRevision(next);setMessage('Disponibilidade e capacidade salvas.');
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível salvar.');setLoaded('');}
    finally {setBusy(false);}
  }
  return <details className="panel"><summary>Disponibilidade e capacidade por dia</summary>
    <p>Sem disponibilidade confirmada, o motorista não deve receber sugestão automática. Deixe os limites vazios quando não houver limite configurado.</p>
    <label className="field"><span>Motorista</span><select value={driver} disabled={busy} onChange={event=>{setDriver(event.target.value);setLoaded('');}}>
      <option value="">Selecione</option>{drivers.filter(item=>item.role==='driver' && item.active).map(item=><option value={item.id} key={item.id}>{item.name}</option>)}
    </select></label>
    <label className="field"><span>Data</span><input type="date" value={date} disabled={busy} onChange={event=>{setDate(event.target.value);setLoaded('');}} /></label>
    <button className="btn secondary" type="button" disabled={busy || !driver || !date} onClick={()=>void load()}>Consultar</button>
    {loaded===key && driver && date && <form onSubmit={event=>void save(event)}>
      <label><input type="checkbox" checked={available} disabled={busy} onChange={event=>setAvailable(event.target.checked)} /> Disponível neste dia</label>
      <label className="field"><span>Limite de volumes</span><input type="number" min="0" max="1000000" step="1" value={volumes} disabled={busy} onChange={event=>setVolumes(event.target.value)} /></label>
      <label className="field"><span>Limite de peso (kg)</span><input type="number" min="0" max="100000000" step="any" value={weight} disabled={busy} onChange={event=>setWeight(event.target.value)} /></label>
      <button className="btn primary" type="submit" disabled={busy}>Salvar disponibilidade</button>
    </form>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </details>;
}
