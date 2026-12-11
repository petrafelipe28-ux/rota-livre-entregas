'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { db, rpc } from '@/lib/supabase';
import { normalizedCep, type ImportRow, type OriginalDeliverySource } from '@/lib/imports';
import { downloadDeliveryFile } from '@/lib/delivery-export';
import { displayBrl } from '@/lib/delivery-display';
import { displayCents } from '@/lib/driver-operation';
import type { Profile, Route } from '@/lib/types';
import { Busy, Field, Modal } from './ui';
import { territorialImpediments, territorialImpedimentLabel } from '@/lib/territorial-impediments';

type Decision = {
  reason: string;
  impediments?: string[];
  driver_id?: string;
  route_id?: string;
  date?: string;
  lat?: number | null;
  lng?: number | null;
  rule?: { name: string; first_cep: string; last_cep: string };
  rules?: { id: string; name: string; first_cep: string; last_cep: string; driver_id?: string; available?: boolean; enough_evidence?: boolean }[];
  proximity?: {
    outcome: 'tie' | 'assigned';
    comparisons: { route_id: string; driver_id: string; base_meters: number; detour_meters: number }[];
  };
};
type Batch = { id: string; version: number; total: number; created_at: string; approved_at?: string };
type Item = { id: string; line: number; payload: ImportRow; decision: Decision; manual_driver_id?: string };
type TerritorialOrigin = { item_id:string; automatic:boolean; route_number:string|null; driver_code:string|null; limit_cents:string|null };
type Audit = {
  id: string; actor_id: string; item_id: string | null; kind: string; reason: string | null;
  previous_driver_id: string | null; new_driver_id: string | null; created_at: string;
};
const reasons: Record<string, string> = {
  invalid_cep: 'CEP inválido ou incompleto',
  unverified_address: 'Endereço sem correspondência conferida para este CEP, cidade e UF',
  address_conflict: 'Bairro informado diverge do endereço conferido',
  no_coverage: 'CEP ou localidade sem cobertura vigente',
  cep_driver_review: 'Revisão territorial necessária',
  ambiguous: 'Coberturas sobrepostas',
  inactive_driver: 'Motorista inativo',
  unverified_area: 'Falta comprovar bairro ou coordenadas exigidas pela cobertura',
  automatic: 'Atribuição por cobertura',
  route_proximity: 'Menor desvio pelas ruas',
  manual: 'Atribuição manual',
};
const labels: Record<string, string> = {
  prepared: 'Lote preparado', recalculated: 'Coberturas reavaliadas', reviewed: 'Entrega revisada', approved: 'Lote aprovado',
  route_proximity: 'Desvio pelas ruas comparado',
};
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
const distance = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 });
const formatDistance = (meters: number) => meters >= 1000 ? `${distance.format(meters / 1000)} km` : `${distance.format(meters)} m`;
function totalBrl(items: Item[], field: 'invoice_amount' | 'order_amount') {
  let cents = 0n;
  let count = 0;
  for (const item of items) {
    const value = item.payload[field];
    if (value != null && Number.isFinite(value)) {
      cents += BigInt(Math.round(value * 100));
      count++;
    }
  }
  return count ? `R$ ${(cents / 100n).toLocaleString('pt-BR')},${String(cents % 100n).padStart(2,'0')} · ${count} com valor` : 'Valor não informado';
}

function totalMeasure(items:Item[],field:'volumes'|'weight') {
  const values=items.map(item=>item.payload[field]).filter((value):value is number=>value != null && Number.isFinite(value));
  return values.length ? `${values.reduce((sum,value)=>sum+value,0).toLocaleString('pt-BR')} (${values.length} informado(s))` : 'Não informado';
}

function totalsByDate(items: Item[]) {
  const dates = new Map<string, Item[]>();
  for (const item of items) {
    if (!item.decision.date) continue;
    const day = item.decision.date;
    const group = dates.get(day) ?? [];
    group.push(item);
    dates.set(day, group);
  }
  return [...dates].sort(([first], [second]) => first.localeCompare(second)).map(([day, group]) => {
    const orders = new Set(group.filter((item) => item.payload.order_number).map((item) =>
      JSON.stringify([item.payload.order_number, item.payload.customer.toLowerCase()]),
    ));
    return <div key={day}>{day.split('-').reverse().join('/')} · {group.length} entrega(s) · {orders.size} pedido(s) identificado(s)<br />
      NF {totalBrl(group, 'invoice_amount')} · Pedidos {totalBrl(group, 'order_amount')}
    </div>;
  });
}

function SourceDetails({ id }: { id: string }) {
  const [source, setSource] = useState<OriginalDeliverySource | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  async function loadSource() {
    if (source || state === 'loading') return;
    setState('loading');
    try {
      const { data, error } = await db().from('distribution_items').select('source').eq('id', id).single();
      if (error) throw error;
      setSource(data.source);
      setState('idle');
    } catch {
      setState('error');
    }
  }
  return <details onToggle={(event) => { if (event.currentTarget.open) void loadSource(); }}>
    <summary>Dados de origem</summary>
    {state === 'loading' && <Busy />}
    {state === 'error' && <p role="alert">Falha ao carregar a origem. <button type="button" className="text-btn" onClick={() => void loadSource()}>Tentar novamente</button></p>}
    {source && <>
      {source.xml && <button type="button" className="btn secondary small" onClick={() => downloadDeliveryFile(
        new Blob([source.xml ?? ''], { type: 'application/xml;charset=utf-8' }), `nfe-${id}.xml`,
      )}>Baixar XML de origem</button>}
      <dl className="distribution-source">{Object.entries(source.fields ?? {}).map(([key, value]) => (
        <div key={key}><dt>{key}</dt><dd>{String(value ?? '')}</dd></div>
      ))}</dl>
    </>}
  </details>;
}

export default function DistributionPanel({ people, routes, initialId, pendingOnly, onApproved }: {
  people: Profile[]; routes: Route[]; initialId: string; pendingOnly: boolean; onApproved: () => Promise<void>;
}) {
  const [batchId, setBatchId] = useState(initialId);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [origins,setOrigins]=useState<TerritorialOrigin[] | null>(null);
  const [editing, setEditing] = useState<Item | null>(null);
  const [viewing, setViewing] = useState<Item | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const [comparison, setComparison] = useState<{ batch: string; ids: string[] } | null>(null);
  const [routingProgress, setRoutingProgress] = useState('');
  const [routingNotice, setRoutingNotice] = useState('');
  const batch = batches.find((value) => value.id === batchId);
  const driverName = (id?: string | null) => people.find((person) => person.id === id)?.name ?? (id ? 'Motorista cadastrado' : 'Em conferência');
  const load = useCallback(async (checkProximity = true) => {
    setError('');
    setLoading(true);
    try {
      const available: Batch[] = [];
      for (let start = 0; ; start += 100) {
        const response = await db().from('distribution_batches').select('id,version,total,created_at,approved_at')
          .order('created_at', { ascending: false }).order('id').range(start, start + 99);
        if (response.error) throw response.error;
        available.push(...response.data);
        if (response.data.length < 100) break;
      }
      const selected = batchId || available[0]?.id;
      setBatches(available);
      if (selected && !batchId) {
        setBatchId(selected);
        return;
      }
      if (!selected) return;
      const [rows, logs, territorialOrigins] = await Promise.all([
        db().from('distribution_items').select('id,line,payload,decision,manual_driver_id').eq('batch_id', selected).order('line').range(0,999),
        db().from('distribution_audit').select('id,item_id,actor_id,kind,reason,previous_driver_id,new_driver_id,created_at').eq('batch_id', selected).order('created_at', { ascending: false }).limit(100),
        rpc('list_territorial_batch_origins',{p_batch:selected}).catch(()=>null),
      ]);
      if (rows.error || logs.error) throw rows.error ?? logs.error;
      const header = available.find((entry) => entry.id === selected);
      const received: Item[] = rows.data;
      if (received.length !== header?.total) throw new Error('Lote incompleto');
      setItems(received);
      setAudit(logs.data);
      setOrigins(Array.isArray(territorialOrigins) ? territorialOrigins as TerritorialOrigin[] : null);
      if (checkProximity) {
        setRoutingNotice('');
        const ids = header?.approved_at ? [] : received.filter(({ decision }) => {
          const active = decision.rules?.filter((rule) => rule.available) ?? [];
          return decision.reason === 'ambiguous' && !decision.proximity && (!decision.date ||
            (decision.lat != null && decision.lng != null && active.every((rule) => rule.enough_evidence)
              && new Set(active.map((rule) => rule.driver_id)).size > 1));
        }).map((item) => item.id);
        setComparison(ids.length ? { batch: selected, ids } : null);
      }
    } catch {
      setError('Não foi possível carregar o lote. Verifique a conexão e a migration 005.');
      setItems([]);
      setAudit([]);
    } finally {
      setLoading(false);
    }
  }, [batchId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (!comparison || comparison.batch !== batchId) return;
    const controller = new AbortController();
    async function compare(batch: string, ids: string[]) {
      let changed = false;
      let failed = false;
      try {
        const { data: { session } } = await db().auth.getSession();
        if (controller.signal.aborted) return;
        if (!session) throw new Error('Sessão indisponível');
        for (const [index, item] of ids.entries()) {
          if (controller.signal.aborted) return;
          setRoutingProgress(`Comparando pelas ruas · ${index + 1} de ${ids.length}`);
          const query = new URLSearchParams({ batch, item });
          const response = await fetch(`/api/distribution/proximity?${query}`, {
            method: 'POST', headers: { Authorization: `Bearer ${session.access_token}` }, signal: controller.signal,
          });
          const { state } = await response.json();
          if (controller.signal.aborted) return;
          if (state === 'disabled') {
            setRoutingNotice('Roteamento ainda indisponível neste ambiente. As entregas com sobreposição continuam em conferência.');
            break;
          }
          if (!response.ok) { failed = true; break; }
          changed ||= state === 'compared' || state === 'changed';
        }
      } catch {
        failed = true;
      } finally {
        if (!controller.signal.aborted) {
          if (failed) setRoutingNotice('A comparação pelas ruas foi interrompida. As entregas sem decisão continuam pendentes.');
          if (changed) await load(false);
          if (!controller.signal.aborted) setRoutingProgress('');
        }
      }
    }
    void compare(comparison.batch, comparison.ids);
    return () => controller.abort();
  }, [comparison, batchId, load]);
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const key = item.decision.driver_id ?? '';
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const pending = groups.get('')?.length ?? 0;
  const originByItem=new Map((origins ?? []).map(origin=>[origin.item_id,origin]));
  const isAutomatic=(item:Item)=>originByItem.get(item.id)?.automatic ?? ['automatic','route_proximity'].includes(item.decision.reason);
  const routeGroups=new Map<string,Item[]>();
  for(const item of items) {
    const route=originByItem.get(item.id)?.route_number;
    if(!route) continue;
    const group=routeGroups.get(route) ?? [];group.push(item);routeGroups.set(route,group);
  }
  async function mutate(action: string, args: Record<string, unknown>, success: string) {
    if (!batch || saving || routingProgress) return;
    setSaving(true);
    setError('');
    setFormError('');
    try {
      await rpc(action, { p_batch: batch.id, p_version: batch.version, ...args });
      setEditing(null);
      setConfirming(false);
      setMessage(success);
      await load();
      if (action === 'approve_distribution') await onApproved();
    } catch (problem) {
      const description = (problem as Error).message;
      if (editing || confirming) setFormError(description);
      else setError(description);
    } finally {
      setSaving(false);
    }
  }
  function saveReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const get = (key: string) => String(form.get(key) ?? '').trim();
    const postalCode = normalizedCep(get('postal_code')) ?? get('postal_code');
    if (form.has('verified') && !normalizedCep(postalCode)) {
      setFormError('Informe um CEP válido para conferir o endereço.');
      return;
    }
    void mutate('review_distribution_item', {
      p_item: editing.id,
      p_address: {
        postal_code: postalCode, address: get('address'), district: get('district'),
        city: get('city'), state: get('state'), lat: get('lat'), lng: get('lng'),
      },
      p_driver: get('driver') || null,
      p_verify: form.has('verified'),
      p_reason: get('reason'),
    }, 'Revisão registrada no histórico.');
  }
  return (
    <section className="panel delivery-tool-panel">
      <div className="section-heading"><div>
        <h2>{pendingOnly ? 'Pendências de distribuição' : 'Distribuição automática'}</h2>
        <p>{pendingOnly ? 'Confira o endereço ou resolva o conflito de cobertura.' : 'Confira o lote e aprove a criação das rotas planejadas.'}</p>
      </div></div>
      <Field label="Lote">
        <select value={batchId} disabled={loading || saving || !!routingProgress} onChange={(event) => { setMessage(''); setRoutingNotice(''); setBatchId(event.target.value); }}>
          {!batches.length && <option value="">Nenhum lote disponível</option>}
          {batches.map((entry) => <option key={entry.id} value={entry.id}>
            {dateTime.format(new Date(entry.created_at))} · {entry.total} entrega(s) · {entry.approved_at ? 'Aprovado' : 'Em revisão'}
          </option>)}
        </select>
      </Field>
      {error && <p className="notice error" role="alert">{error} <button className="text-btn" onClick={() => void load()}>Atualizar</button></p>}
      {message && <p className="notice info" role="status">{message}</p>}
      {(routingProgress || routingNotice) && <p className="notice info" role="status">{routingProgress || routingNotice}</p>}
      {loading ? <Busy /> : batch && items.length ? (
        <>
          <div className="distribution-metrics">
            <div><b>{items.length}</b> Importadas para revisão</div>
            <div><b>{items.filter((item) => item.decision.reason === 'automatic').length}</b> Atribuídas por cobertura</div>
            {items.some((item) => item.decision.reason === 'route_proximity') && <div><b>{items.filter((item) => item.decision.reason === 'route_proximity').length}</b> Atribuídas por menor desvio</div>}
            <div><b>{items.filter((item) => item.decision.driver_id && isAutomatic(item)).length}</b> Atribuições automáticas</div>
            {origins!==null && <div><b>{items.filter((item) => item.decision.driver_id && !isAutomatic(item)).length}</b> Atribuições manuais ou legadas</div>}
            <div><b>{pending}</b> Pendentes</div>
            <div><b>{totalBrl(items, 'invoice_amount')}</b> Total das notas fiscais</div>
            <div><b>{totalBrl(items, 'order_amount')}</b> Total dos pedidos</div>
          </div>
          <p className="muted">Os totais financeiros somam os valores informados nas linhas de entrega.</p>
          {origins===null && <p className="notice info">A origem territorial das sugestões não está disponível neste ambiente.</p>}
          {routeGroups.size>0 && <details><summary>Totais por rota territorial</summary>{[...routeGroups].map(([route,group])=><p key={route}><strong>RT-{route.padStart(3,'0')}</strong> · {group.length} entrega(s) · Volumes: {totalMeasure(group,'volumes')} · Peso (kg): {totalMeasure(group,'weight')} · NF {totalBrl(group,'invoice_amount')}</p>)}<p>O limite financeiro é conferido por saída na aprovação.</p></details>}
          {pending > 0 && <p className="notice warning"><AlertTriangle size={17} /> Pendente de conferência — região não identificada ou ambígua.</p>}
          {pendingOnly && pending === 0 && <p className="notice info">O lote está sem pendências.</p>}
          <div className="distribution-groups">
            {[...groups].filter(([id]) => !pendingOnly || id === '').map(([id, deliveries]) => {
              const driverOrigin=deliveries.map(item=>originByItem.get(item.id)).find(Boolean);
              return (
              <details key={id} open={!id || groups.size === 1}>
                <summary>{id ? driverName(id) : 'Pendentes de conferência'} · {deliveries.length} entrega(s)</summary>
                <div className="distribution-group-totals">{id ? totalsByDate(deliveries) :
                  <>NF {totalBrl(deliveries, 'invoice_amount')} · Pedidos {totalBrl(deliveries, 'order_amount')}</>}
                  {id && driverOrigin && <div>
                    Código {driverOrigin.driver_code ?? 'não informado'} · Limite financeiro por saída: {driverOrigin.limit_cents == null ? 'não configurado' : displayCents(BigInt(driverOrigin.limit_cents))}
                    <br />Volumes: {totalMeasure(deliveries,'volumes')} · Peso (kg): {totalMeasure(deliveries,'weight')}
                  </div>}
                </div>
                <div className="table-wrap"><table>
                  <thead><tr><th>Entrega</th><th>Endereço</th><th>Valores</th><th>Decisão</th><th>Ação</th></tr></thead>
                  <tbody>{deliveries.map((item) => (
                    <tr key={item.id}>
                      <td><strong>{item.payload.customer}</strong><small>Pedido {item.payload.order_number || '—'} · NF {item.payload.invoice_number || '—'}</small></td>
                      <td>{item.payload.address}<small>{item.payload.district ? `${item.payload.district} · ` : ''}{item.payload.city}/{item.payload.state} · CEP {item.payload.postal_code || '—'}</small></td>
                      <td>{displayBrl(item.payload.invoice_amount)}<small>Pedido {displayBrl(item.payload.order_amount)}</small></td>
                      <td>{item.decision.driver_id && originByItem.has(item.id) ? (isAutomatic(item) ? 'Sugestão territorial automática' : 'Escolha territorial manual') : reasons[item.decision.reason] ?? item.decision.reason}
                        {!item.decision.driver_id && item.decision.impediments?.length ? <small>{territorialImpediments(item.decision).map(territorialImpedimentLabel).join(' · ')}</small> : null}
                         {originByItem.get(item.id)?.route_number && <small>Rota RT-{originByItem.get(item.id)!.route_number!.padStart(3,'0')}</small>}
                        {item.decision.rule && <small>{item.decision.rule.name} · {item.decision.rule.first_cep} a {item.decision.rule.last_cep}</small>}
                        {item.decision.rules?.map((rule) => <small key={rule.id}>{rule.name} · {rule.first_cep} a {rule.last_cep}</small>)}
                        {item.decision.proximity?.outcome === 'tie' && <small>Mesmo desvio em metros para dois ou mais motoristas</small>}
                        {item.decision.proximity?.comparisons.map((entry) => (
                          <small key={entry.route_id}>
                            {driverName(entry.driver_id)} · {routes.find((route) => route.id === entry.route_id)?.name ?? 'Rota planejada'}
                            {' · '}+{formatDistance(entry.detour_meters)}{entry.route_id === item.decision.route_id ? ' · Selecionada' : ''}
                          </small>
                        ))}
                        {item.decision.date && <small>Previsão {item.decision.date}</small>}
                      </td>
                      <td>{batch.approved_at
                        ? <button className="btn secondary small" onClick={() => setViewing(item)}>Ver origem</button>
                        : <button className="btn secondary small" disabled={saving || !!routingProgress} onClick={() => { setFormError(''); setEditing(item); }}>Revisar</button>}
                      </td>
                    </tr>
                  ))}</tbody>
                </table></div>
              </details>
            );})}
          </div>
          {!batch.approved_at && (
            <div className="actions">
              <button className="btn secondary" disabled={saving || !!routingProgress} onClick={() => void load()}>Atualizar lote</button>
              <button className="btn secondary" disabled={saving || !!routingProgress} onClick={() => void mutate('recalculate_distribution', {}, 'Coberturas reavaliadas.')}><RefreshCw size={16} /> Recalcular</button>
              {!pendingOnly && <button className="btn primary" disabled={saving || !!routingProgress || pending > 0} onClick={() => { setFormError(''); setConfirming(true); }}>Aprovar distribuição</button>}
            </div>
          )}
          {batch.approved_at && <p className="notice success">Lote aprovado. Revise e libere as rotas na aba Rotas de entrega.</p>}
          <details className="distribution-history">
            <summary>Histórico do lote · últimos 100 registros</summary>
            <ul>{audit.map((entry) => (
              <li key={entry.id}>
                <strong>{labels[entry.kind] ?? entry.kind}</strong> · {dateTime.format(new Date(entry.created_at))} · {driverName(entry.actor_id)}
                {entry.item_id && <div>Entrega {items.find((item) => item.id === entry.item_id)?.line ?? ''} · {driverName(entry.previous_driver_id)} → {driverName(entry.new_driver_id)}</div>}
                {entry.reason && <div>{entry.reason}</div>}
              </li>
            ))}</ul>
          </details>
        </>
      ) : !error && <p className="table-empty">Importe um arquivo e envie para análise para criar o primeiro lote.</p>}
      {viewing && <Modal title="Origem da entrega" onClose={() => setViewing(null)}>
        <p>{viewing.payload.customer}</p>
        <SourceDetails id={viewing.id} />
      </Modal>}
      {editing && (
        <Modal title="Revisar entrega" onClose={() => !saving && setEditing(null)}>
          <form key={editing.id} onSubmit={saveReview}>
            <p><strong>{editing.payload.customer}</strong> · {reasons[editing.decision.reason]}</p>
            <div className="form-grid">
              <Field label="Endereço completo"><input name="address" required maxLength={500} defaultValue={editing.payload.address} /></Field>
              <Field label="CEP"><input name="postal_code" inputMode="numeric" defaultValue={editing.payload.postal_code} /></Field>
              <Field label="Cidade"><input name="city" required maxLength={150} defaultValue={editing.payload.city} /></Field>
              <Field label="UF"><input name="state" pattern="[A-Za-z]{2}" required maxLength={2} defaultValue={editing.payload.state} /></Field>
              <Field label="Bairro"><input name="district" maxLength={150} defaultValue={editing.payload.district} /></Field>
              <Field label="Atribuição"><select name="driver" defaultValue={editing.manual_driver_id ?? ''}>
                <option value="">Usar somente cobertura cadastrada</option>
                {people.filter((person) => person.role === 'driver' && person.active).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
              </select></Field>
            </div>
            <label className="checkbox-field"><input type="checkbox" name="verified" /> Confirmei que o CEP e o endereço correspondem em fonte confiável</label>
            <div className="form-grid">
              <Field label="Latitude conferida opcional"><input name="lat" type="number" step="any" min={-90} max={90} /></Field>
              <Field label="Longitude conferida opcional"><input name="lng" type="number" step="any" min={-180} max={180} /></Field>
            </div>
            <Field label="Justificativa e fonte da conferência"><textarea name="reason" required minLength={5} maxLength={1000} rows={3} /></Field>
            <SourceDetails key={editing.id} id={editing.id} />
            {formError && <p className="notice error" role="alert">{formError}</p>}
            <button className="btn primary" disabled={saving}>{saving ? <Busy /> : 'Salvar revisão'}</button>
          </form>
        </Modal>
      )}
      {confirming && (
        <Modal title="Aprovar distribuição" onClose={() => !saving && setConfirming(false)}>
          <p>Confirme a distribuição de {items.length} entrega(s). As rotas serão preparadas para liberação pelo gestor.</p>
          {formError && <p className="notice error" role="alert">{formError}</p>}
          <div className="actions">
            <button className="btn secondary" disabled={saving} onClick={() => setConfirming(false)}>Voltar</button>
            <button className="btn primary" disabled={saving} onClick={() => void mutate('approve_distribution', {}, 'Distribuição aprovada. As rotas estão planejadas para revisão e liberação.')}>{saving ? <Busy /> : 'Confirmar aprovação'}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}
