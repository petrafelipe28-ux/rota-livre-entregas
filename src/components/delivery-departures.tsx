'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronRight, MapPin, Search } from 'lucide-react';
import { allRows, rpc } from '@/lib/supabase';
import { buildDepartureGroups, departureLabel, matchesDelivery } from '@/lib/delivery-departures';
import { displayPlannedDate } from '@/lib/delivery-display';
import { statusLabel, type Delivery, type DeliveryDeparture, type DepartureRequest, type Profile, type Route, type Status } from '@/lib/types';
import DeliveryInformation from './delivery-information';
import { DeliveryStatus, Empty, Field, Modal } from './ui';

type Operation =
  | { kind: 'request' }
  | { kind: 'review'; request: DepartureRequest; approve: boolean }
  | { kind: 'release'; departure: DeliveryDeparture };

const pageSize = 24;
const requestLabel = { pending: 'Aguardando aprovação', approved: 'Aprovada', rejected: 'Rejeitada' };
const formatCep = (cep: string) => cep.replace(/^(\d{5})(\d{3})$/, '$1-$2');

export default function DeliveryDepartures({ profile, people, routes, deliveries, onRefresh, onOpenRoute }: {
  profile: Profile; people: Profile[]; routes: Route[]; deliveries: Delivery[];
  onRefresh: () => Promise<void>; onOpenRoute?: (routeId: string, deliveryId: string) => void;
}) {
  const manager = profile.role === 'manager';
  const [departures, setDepartures] = useState<DeliveryDeparture[]>([]);
  const [requests, setRequests] = useState<DepartureRequest[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [tab, setTab] = useState<'current' | 'future'>('current');
  const [chosen, setChosen] = useState('');
  const [owner, setOwner] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [date, setDate] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [reviewLimit, setReviewLimit] = useState(pageSize);
  const [selectedId, setSelectedId] = useState('');
  const [operation, setOperation] = useState<Operation | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const groups = useMemo(() => buildDepartureGroups(routes, deliveries, departures, manager ? undefined : profile.id),
    [routes, deliveries, departures, manager, profile.id]);
  const byId = useMemo(() => new Map(deliveries.map((delivery) => [delivery.id, delivery])), [deliveries]);
  const byRoute = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes]);
  const selected = byId.get(selectedId);
  const selectedRoute = selected && byRoute.get(selected.route_id);
  const selectedDeparture = departures.find((wave) => wave.id === selectedRoute?.departure_id);
  const selectedNumber = selectedDeparture?.number ?? 1;
  const selectedHistory = requests.filter((request) => request.delivery_id === selectedId);
  const pendingReviews = requests.filter((request) => request.status === 'pending' && (!owner || request.driver_id === owner));
  const displayDriver = (id: string) => people.find((person) => person.id === id)?.name ?? 'Motorista';

  const load = useCallback(async () => {
    try {
      const [waves, moves] = await Promise.all([
        allRows<DeliveryDeparture>('delivery_departures'),
        allRows<DepartureRequest>('delivery_departure_requests'),
      ]);
      setDepartures(waves);
      setRequests(moves.sort((a, b) => b.created_at.localeCompare(a.created_at)));
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, []);
  useEffect(() => {
    void load();
    function synchronize() {
      if (document.visibilityState !== 'visible') return;
      void load();
      if (!manager) void onRefresh();
    }
    const timer = window.setInterval(synchronize, 30_000);
    window.addEventListener('focus', synchronize);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', synchronize);
    };
  }, [load, onRefresh, manager]);

  const activeGroups = groups.filter((group) => group.future === (tab === 'future') && (!owner || group.driverId === owner));
  const matching = activeGroups.filter((group) => !chosen || chosen === group.key).map((group) => ({
    ...group, visibleEntries: group.entries.filter((entry) => matchesDelivery(entry, query, status, date)),
  }));
  const total = matching.reduce((count, group) => count + group.visibleEntries.length, 0);
  let remaining = limit;
  const currentGroups = matching.flatMap((group) => {
    if (!group.visibleEntries.length || remaining <= 0) return [];
    const entries = group.visibleEntries.slice(0, remaining);
    remaining -= entries.length;
    return [{ ...group, visibleEntries: entries }];
  });

  function closeDialog() {
    if (busy) return;
    if (operation) setOperation(null);
    else setSelectedId('');
    setError('');
  }
  async function confirmOperation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!operation || busy) return;
    const form = new FormData(event.currentTarget);
    const reason = String(form.get('reason') ?? '').trim();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (operation.kind === 'request' && selected && selectedRoute) {
        await rpc('request_delivery_departure', {
          p_delivery: selected.id, p_version: selectedRoute.version,
          p_number: manager ? Number(form.get('number')) : 2, p_reason: reason,
        });
        setMessage('Solicitação registrada. A entrega segue na saída atual até a aprovação.');
      } else if (operation.kind === 'review') {
        await rpc('review_delivery_departure', {
          p_request: operation.request.id, p_version: operation.request.version, p_approve: operation.approve, p_note: reason,
        });
        setMessage(operation.approve ? 'Solicitação aprovada. A entrega está na saída programada.' : 'Solicitação rejeitada.');
      } else if (operation.kind === 'release') {
        await rpc('release_delivery_departure', {
          p_departure: operation.departure.id, p_version: operation.departure.version,
        });
        setMessage('Saída liberada para o motorista.');
      }
      setOperation(null);
      await Promise.all([load(), onRefresh()]);
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const canRequest = available && selected?.status === 'pending' && selectedRoute?.state === 'planned'
    && !selectedRoute.released && selectedNumber < 99 && !selectedDeparture?.released_at && (manager || selectedNumber === 1)
    && !selectedHistory.some((request) => request.status === 'pending');
  const title = operation?.kind === 'request'
    ? manager ? 'Programar saída futura' : 'Deixar para a 2ª saída'
    : operation?.kind === 'review' ? operation.approve ? 'Aprovar solicitação' : 'Rejeitar solicitação'
      : operation?.kind === 'release' ? `Liberar ${departureLabel(operation.departure.number)}` : 'Detalhes da entrega';

  return (
    <section className="departure-board" aria-labelledby="departure-heading">
      <div className="driver-route-toolbar">
        <h2 id="departure-heading">{manager ? 'Entregas por saída' : 'Minhas entregas'}</h2>
        <div className="driver-view-buttons" role="group" aria-label="Etapa das entregas">
          <button type="button" className="btn secondary" aria-pressed={tab === 'current'} onClick={() => { setTab('current'); setChosen(''); setLimit(pageSize); }}>
            Entregas da saída atual
          </button>
          <button type="button" className="btn secondary" aria-pressed={tab === 'future'} onClick={() => { setTab('future'); setChosen(''); setLimit(pageSize); }}>
            Próximas saídas
          </button>
        </div>
      </div>
      <div className="departure-filters">
        <Field label="Buscar entregas">
          <span className="departure-search"><Search size={16} aria-hidden="true" /><input value={query} placeholder="Cliente, pedido, NF ou CEP" onChange={(event) => { setQuery(event.target.value); setLimit(pageSize); }} /></span>
        </Field>
        <Field label="Status da entrega"><select value={status} onChange={(event) => { setStatus(event.target.value as Status | ''); setLimit(pageSize); }}>
          <option value="">Todos</option>
          {Object.entries(statusLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></Field>
        <Field label="Data da entrega"><input type="date" value={date} onChange={(event) => { setDate(event.target.value); setLimit(pageSize); }} /></Field>
        {manager && <Field label="Motorista"><select value={owner} onChange={(event) => { setOwner(event.target.value); setChosen(''); setLimit(pageSize); setReviewLimit(pageSize); }}>
          <option value="">Todos</option>
          {people.filter((person) => person.role === 'driver').map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </select></Field>}
        {tab === 'future' && activeGroups.length > 1 && <Field label="Saída programada">
          <select value={chosen} onChange={(event) => { setChosen(event.target.value); setLimit(pageSize); }}>
            <option value="">Todas as próximas saídas</option>
            {activeGroups.map((group) => <option key={group.key} value={group.key}>{departureLabel(group.number)} · {displayPlannedDate(group.date)}{manager ? ` · ${displayDriver(group.driverId)}` : ''}</option>)}
          </select>
        </Field>}
      </div>
      {available === false && <p className="notice warning">O controle de saídas está indisponível. Confira a conexão e a migration 007.</p>}
      {message && <p className="notice success" role="status">{message}</p>}
      {manager && !!pendingReviews.length && (
        <section className="panel departure-reviews" aria-label="Solicitações de mudança">
          <h3>Solicitações pendentes · {pendingReviews.length}</h3>
          {pendingReviews.slice(0, reviewLimit).map((request) => {
            const delivery = byId.get(request.delivery_id);
            const source = byRoute.get(request.source_route_id);
            const approvalBlocked = !source || source.released || source.state !== 'planned'
              || delivery?.route_id !== source.id || delivery.status !== 'pending';
            return <article key={request.id}>
              <div>
                <strong>{delivery?.customer ?? 'Entrega'}{delivery?.order_number ? ` · Pedido ${delivery.order_number}` : ''}</strong>
                <p>{displayDriver(request.driver_id)} · {departureLabel(request.target_number)} · {displayPlannedDate(request.planned_date)}</p>
                <p>{request.reason}</p>
                {approvalBlocked && <p>Rota ou entrega alterada. Revise a solicitação para rejeitá-la.</p>}
              </div>
              <div className="actions">
                <button className="btn secondary small" onClick={() => setOperation({ kind: 'review', request, approve: false })}>Rejeitar</button>
                <button className="btn primary small" disabled={approvalBlocked} onClick={() => setOperation({ kind: 'review', request, approve: true })}>Aprovar</button>
              </div>
            </article>;
          })}
          {pendingReviews.length > reviewLimit && <button className="btn secondary" onClick={() => setReviewLimit(reviewLimit + pageSize)}>Ver mais solicitações</button>}
        </section>
      )}
      <p className="muted" aria-live="polite">{Math.min(limit, total)} de {total} entregas</p>
      {currentGroups.map((group) => (
        <section key={group.key} className="departure-group">
          <header>
            <div>
              <h3>{departureLabel(group.number)} · {displayPlannedDate(group.date)}</h3>
              <p>{displayDriver(group.driverId)} · {group.entries.length} {group.entries.length === 1 ? 'entrega' : 'entregas'}</p>
            </div>
            {group.plan && <span className="badge planned">{group.plan.released_at ? 'Aprovada e liberada' : 'Aprovada · Aguardando liberação'}</span>}
            {manager && group.plan && !group.plan.released_at && <button className="btn secondary small" onClick={() => setOperation({ kind: 'release', departure: group.plan! })}>Liberar saída</button>}
          </header>
          <div className="driver-route-grid">
            {group.visibleEntries.map(({ delivery, route }) => (
              <button type="button" key={delivery.id} className="driver-route-card departure-card" onClick={() => { setSelectedId(delivery.id); setError(''); }}>
                <span className="departure-card-top"><strong>{delivery.customer}</strong><DeliveryStatus status={delivery.status} /></span>
                <span>Pedido {delivery.order_number || '—'} · NF {delivery.invoice_number || '—'}</span>
                <span className="departure-address"><MapPin size={16} aria-hidden="true" /> <span>{delivery.address}<br />
                  {delivery.district && `${delivery.district} · `}{delivery.city}/{delivery.state} · CEP {formatCep(delivery.postal_code)}</span></span>
                <span>{delivery.volumes == null ? 'Volumes não informados' : `${delivery.volumes} ${delivery.volumes === 1 ? 'volume' : 'volumes'}`}</span>
                <span className="departure-card-date"><CalendarDays size={15} aria-hidden="true" /> {departureLabel(group.number)} · {displayPlannedDate(delivery.scheduled_date || route.planned_date)}</span>
                {!route.released && <span className="muted">Rota aguardando liberação</span>}
                <span className="driver-route-link">Ver entrega <ChevronRight size={17} aria-hidden="true" /></span>
              </button>
            ))}
          </div>
        </section>
      ))}
      {!total && <Empty title={tab === 'future' ? 'Nenhuma próxima saída encontrada' : 'Nenhuma entrega encontrada'}
        text={query || status || date || owner ? 'Ajuste a busca ou os filtros.' : tab === 'future' ? 'As entregas aparecem aqui após aprovação do gestor.' : 'Confira as próximas saídas ou aguarde novas entregas liberadas.'} />}
      {total > limit && <button type="button" className="btn secondary" onClick={() => setLimit(limit + pageSize)}>Mostrar mais entregas</button>}

      {(operation || (selected && selectedRoute)) && <Modal key={operation?.kind ?? selectedId} title={title} onClose={closeDialog}>
        {operation ? <form key={operation.kind} onSubmit={confirmOperation}>
          {operation.kind === 'request' && selectedRoute && <>
            <p>A entrega fica na saída atual até o gestor aprovar a mudança.</p>
            {manager && <Field label="Número da saída"><input name="number" type="number" min={selectedNumber + 1} max={99} defaultValue={selectedNumber + 1} required /></Field>}
          </>}
          {operation.kind === 'review' && <p>{displayDriver(operation.request.driver_id)} · {departureLabel(operation.request.target_number)} · {operation.request.reason}</p>}
          {operation.kind === 'release' ? <p>Confirme a liberação das entregas de {displayDriver(operation.departure.driver_id)} em {displayPlannedDate(operation.departure.planned_date)}.</p>
            : <Field label={operation.kind === 'review' && operation.approve ? 'Observação opcional' : 'Motivo'}>
              <textarea name="reason" rows={3} minLength={operation.kind === 'review' && operation.approve ? undefined : 5} maxLength={1000}
                required={operation.kind === 'request' || !operation.approve} />
            </Field>}
          {error && <p className="notice error" role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="btn secondary" onClick={closeDialog} disabled={busy}>Voltar</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Salvando…' : 'Confirmar'}</button>
          </div>
        </form> : selected && selectedRoute && <>
          <h3>{selected.customer}</h3>
          <DeliveryInformation delivery={selected} />
          <dl className="departure-detail">
            <div><dt>Rota</dt><dd>{selectedRoute.name}{!selectedRoute.released && ' · Aguardando liberação'}</dd></div>
            <div><dt>Saída</dt><dd>{departureLabel(selectedNumber)}</dd></div>
            <div><dt>Data prevista</dt><dd>{displayPlannedDate(selected.scheduled_date || selectedRoute.planned_date)}</dd></div>
            <div><dt>Observações</dt><dd>{selected.notes || 'Sem observações'}</dd></div>
          </dl>
          {selected.status === 'pending' && selectedRoute.state === 'planned' && selectedRoute.released && (
            <p className="muted">Mudanças de saída estão disponíveis antes da liberação da rota.</p>
          )}
          {!!selectedHistory.length && <details className="departure-history" open={selectedHistory.some((request) => request.status === 'pending')}>
            <summary>Histórico de mudanças de saída</summary>
            <ul>{selectedHistory.map((request) => <li key={request.id}>
              <strong>{requestLabel[request.status]} · {departureLabel(request.target_number)}</strong>
              <p>{request.reason}{request.review_note && ` · ${request.review_note}`}</p>
            </li>)}</ul>
          </details>}
          <div className="actions">
            {canRequest && <button className="btn secondary" onClick={() => setOperation({ kind: 'request' })}>{manager ? 'Programar outra saída' : 'Deixar para a 2ª saída'}</button>}
            {selectedRoute.released && onOpenRoute && <button className="btn primary" onClick={() => onOpenRoute(selectedRoute.id, selected.id)}>Abrir rota e sequência</button>}
          </div>
        </>}
      </Modal>}
    </section>
  );
}
