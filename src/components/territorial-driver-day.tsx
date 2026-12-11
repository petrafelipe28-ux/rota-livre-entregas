'use client';

import { useState } from 'react';
import { rpc } from '@/lib/supabase';
import type { Profile } from '@/lib/types';

type Settings = { available:boolean; max_volumes:number|null; max_weight:number|null; revision:number };

export default function TerritorialDriverDay({drivers}:{drivers:Profile[]}) {
  const [mode,setMode]=useState<'default'|'day'>('default');
  const [driver,setDriver]=useState('');
  const [date,setDate]=useState('');
  const [loaded,setLoaded]=useState('');
  const [revision,setRevision]=useState(0);
  const [available,setAvailable]=useState(false);
  const [volumes,setVolumes]=useState('');
  const [weight,setWeight]=useState('');
  const [confirmUnlimited,setConfirmUnlimited]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const key=`${mode}:${driver}:${mode==='day' ? date : ''}`;

  async function load() {
    if(!driver || (mode==='day' && !date)) return;
    setBusy(true);setError('');setMessage('');setLoaded('');
    try {
      const result=await rpc(mode==='day' ? 'get_territorial_driver_day' : 'get_territorial_driver_defaults',
        mode==='day' ? {p_driver:driver,p_date:date} : {p_driver:driver});
      if(!Array.isArray(result) || result.length>1) throw new Error('Resposta inválida do banco.');
      const row=result[0] as Settings | undefined;
      setRevision(row?.revision ?? 0);setAvailable(row?.available ?? false);
      setVolumes(row?.max_volumes == null ? '' : String(row.max_volumes));
      setWeight(row?.max_weight == null ? '' : String(row.max_weight));
      setConfirmUnlimited(false);setLoaded(key);
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível consultar a disponibilidade.');}
    finally {setBusy(false);}
  }
  async function save(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(loaded!==key || busy) return;
    if(available && (volumes==='' || weight==='') && !confirmUnlimited) {setError('Confirme explicitamente os limites sem restrição ou preencha os valores.');return;}
    setBusy(true);setError('');setMessage('');
    try {
      const values={p_driver:driver,p_revision:revision,p_available:available,
        p_max_volumes:volumes==='' ? null : Number(volumes),p_max_weight:weight==='' ? null : Number(weight)};
      const next=await rpc(mode==='day' ? 'set_territorial_driver_day' : 'set_territorial_driver_defaults',
        mode==='day' ? {...values,p_date:date} : values);
      if(typeof next!=='number' || !Number.isInteger(next)) throw new Error('O banco não confirmou a atualização.');
      setRevision(next);setMessage('Disponibilidade e capacidade salvas.');
    } catch(reason) {setError(reason instanceof Error ? reason.message : 'Não foi possível salvar.');setLoaded('');}
    finally {setBusy(false);}
  }
  return <div className="panel"><h3>Disponibilidade e capacidade</h3>
    <p>O padrão é definido pelo gestor e vale até ser alterado. Uma configuração por data substitui o padrão. Sem configuração, o motorista não recebe sugestão automática.</p>
    <label className="field"><span>Tipo de configuração</span><select value={mode} disabled={busy} onChange={event=>{setMode(event.target.value as 'default'|'day');setLoaded('');}}><option value="default">Padrão do motorista</option><option value="day">Exceção por data</option></select></label>
    <label className="field"><span>Motorista</span><select value={driver} disabled={busy} onChange={event=>{setDriver(event.target.value);setLoaded('');}}>
      <option value="">Selecione</option>{drivers.filter(item=>item.role==='driver' && item.active).map(item=><option value={item.id} key={item.id}>{item.name}</option>)}
    </select></label>
    {mode==='day' && <label className="field"><span>Data</span><input type="date" value={date} disabled={busy} onChange={event=>{setDate(event.target.value);setLoaded('');}} /></label>}
    <button className="btn secondary" type="button" disabled={busy || !driver || (mode==='day' && !date)} onClick={()=>void load()}>Consultar</button>
    {loaded===key && driver && (mode==='default' || date) && <form onSubmit={event=>void save(event)}>
      {revision===0 && <p>Nenhuma configuração cadastrada. Salve somente após confirmar as condições.</p>}
      <label><input type="checkbox" checked={available} disabled={busy} onChange={event=>setAvailable(event.target.checked)} /> {mode==='day' ? 'Disponível nesta data' : 'Disponível por padrão'}</label>
      <label className="field"><span>Limite de volumes</span><input type="number" min="0" max="1000000" step="1" value={volumes} disabled={busy} onChange={event=>{setVolumes(event.target.value);setConfirmUnlimited(false);}} /></label>
      <label className="field"><span>Limite de peso (kg)</span><input type="number" min="0" max="100000000" step="any" value={weight} disabled={busy} onChange={event=>{setWeight(event.target.value);setConfirmUnlimited(false);}} /></label>
      <p>Campos vazios significam ausência de limite nesta medida; zero significa capacidade zero. A restrição financeira por saída permanece independente.</p>
      {available && (volumes==='' || weight==='') && <label><input type="checkbox" checked={confirmUnlimited} disabled={busy} onChange={event=>setConfirmUnlimited(event.target.checked)} /> Confirmo que os campos vazios não terão limite de capacidade.</label>}
      <button className="btn primary" type="submit" disabled={busy || (available && (volumes==='' || weight==='') && !confirmUnlimited)}>Salvar disponibilidade</button>
    </form>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
  </div>;
}
