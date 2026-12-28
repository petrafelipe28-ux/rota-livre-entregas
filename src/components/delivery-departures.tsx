'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, GripVertical, Map as MapIcon, MapPin, Search } from 'lucide-react';
import { allRows, db, rpc } from '@/lib/supabase';
import {
  buildDepartureGroups, departureLabel, departureRouteVersions, editableDepartureDeliveries, matchesDelivery,
  moveDepartureDelivery, routeOriginLabels, type DepartureEntry, type DepartureGroup,
} from '@/lib/delivery-departures';
import { displayCep, displayPlannedDate } from '@/lib/delivery-display';
import { eventLabel, statusLabel, type Delivery, type DeliveryDeparture, type DepartureOrder, type DepartureRequest, type Event, type Profile, type Route, type Status } from '@/lib/types';
import DeliveryInformation from './delivery-information';
import DriverDepartureDashboard from './driver-departure-dashboard';
import { guarulhosOnline, isGuarulhosPilot, offlineDepartureMessage } from '@/lib/guarulhos-pilot';
import { DeliveryStatus, Empty, Field, Modal } from './ui';

type Operation =
  | { kind: 'move'; routeId: string; version: number; number: number }
  | { kind: 'review'; request: DepartureRequest; approve: boolean }
  | { kind: 'release'; departure: DeliveryDeparture };

const pageSize = 24;
const requestLabel = { pending: 'Aguardando aprovação', approved: 'Aprovada', rejected: 'Rejeitada' };
function DeliveryHistory({ id, people }: { id: string; people: Profile[] }) {
  const [events, setEvents] = useState<Event[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      const records: Event[] = [];
      try {
        for (let offset = 0; ; offset += 1000) {
          const { data, error } = await db().from('events').select('*').eq('delivery_id', id)
            .order('created_at', { ascending: false }).order('id').range(offset, offset + 999);
          if (error) throw error;
          if (!active) return;
          records.push(...data);
          if (data.length < 1000) break;
        }
        setEvents(records);
      } catch {
        if (active) setError(true);
      }
    }
    void load();
    return () => { active = false; };
  }, [id]);
  return <details className="departure-history">
    <summary>Histórico operacional</summary>
    {error ? <p>Não foi possível consultar o histórico.</p> : events === null ? <p>Carregando histórico…</p>
      : events.length ? <ul>{events.map((event) => <li key={event.id}>
        <strong>{eventLabel[event.kind] ?? event.kind}</strong>
        <p>{new Date(event.created_at).toLocaleString('pt-BR')}</p>
        {event.kind === 'departure_moved' && <>
          <p>{people.find((person) => person.id === event.actor_id)?.name ?? (event.data.actor_role === 'manager' ? 'Gestor' : 'Motorista')}</p>
          <p>{departureLabel(Number(event.data.source_number))} → {departureLabel(Number(event.data.destination_number))}</p>
          {typeof event.data.reason === 'string' && event.data.reason && <p>{event.data.reason}</p>}
        </>}
      </li>)}</ul> : <p>Nenhum evento operacional disponível para esta entrega.</p>}
  </details>;
}
type OrderEdit = {
  discardRevision?: number;
  group: DepartureGroup;
  entries: Map<string, DepartureEntry>;
  ids: string[];
  original: string[];
  versions: Record<string, number>;
  editable: Set<string>;
};

export default function DeliveryDepartures({ profile, people, routes, deliveries, onRefresh, onOpenMap, onDeparturesChange, orders, active = true, onDirtyChange, discardRevision, onDateChange }: {
  profile: Profile; people: Profile[]; routes: Route[]; deliveries: Delivery[];
  onRefresh: () => Promise<void>; onOpenMap?: (groupKey: string) => void;
  onDeparturesChange?: (waves: DeliveryDeparture[], driverId: string) => void;
  onDateChange?: (date: string) => void;
  orders?: DepartureOrder[] | null; active?: boolean; onDirtyChange?: (dirty: boolean) => void; discardRevision?: number;
}) {
  const manager = profile.role === 'manager';
  const readOnlyPilot = isGuarulhosPilot();
  const [pilotConnected, setPilotConnected] = useState(false);
  useEffect(() => {
    if (!readOnlyPilot) return;
    let revision = 0;
    const verify = async () => {
      const current = ++revision;
      const online = await guarulhosOnline();
      if (current === revision) setPilotConnected(online);
    };
    const disconnect = () => {
      revision++;
      setPilotConnected(false);
    };
    void verify();
    const timer = window.setInterval(verify, 20_000);
    window.addEventListener('online', verify);
    window.addEventListener('offline', disconnect);
    window.addEventListener('focus', verify);
    return () => {
      revision++;
      window.clearInterval(timer);
      window.removeEventListener('online', verify);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('focus', verify);
    };
  }, [readOnlyPilot]);
  const [departures, setDepartures] = useState<DeliveryDeparture[]>([]);
  const [requests, setRequests] = useState<DepartureRequest[]>([]);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [tab, setTab] = useState<'current' | 'future'>('current');
  const [chosen, setChosen] = useState('');
  const [confirmedRouteIds, setConfirmedRouteIds] = useState<string[]>([]);
  const [confirmationLoaded, setConfirmationLoaded] = useState(false);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`rotas:driver-confirmations:${profile.id}`);
      setConfirmedRouteIds(raw ? JSON.parse(raw).filter((id: unknown): id is string => typeof id === 'string') : []);
    } catch { setConfirmedRouteIds([]); }
    setConfirmationLoaded(true);
  }, [profile.id]);
  const confirmedRoutes = useMemo(() => new Set(confirmedRouteIds), [confirmedRouteIds]);
  function confirmRoute(id: string) {
    if (confirmedRoutes.has(id)) return;
    const next = [...confirmedRouteIds, id];
    try {
      window.localStorage.setItem(`rotas:driver-confirmations:${profile.id}`, JSON.stringify(next));
      setConfirmedRouteIds(next);
      setMessage('Rota confirmada. Suas entregas estão disponíveis abaixo.');
    } catch { setError('Não foi possível salvar a confirmação neste navegador. Tente novamente.'); }
  }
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
  const [orderEdit, setEditing] = useState<OrderEdit | null>(null);
  const editing = orderEdit?.discardRevision === discardRevision ? orderEdit : null;
  const dirty = editing !== null;
  const [dragged, setDragged] = useState<string>();
  const [orderError, setOrderError] = useState('');
  const groups = useMemo(() => buildDepartureGroups(routes, deliveries, departures, manager ? undefined : profile.id, orders ?? []),
    [routes, deliveries, departures, manager, profile.id, orders]);
  const originLabels = useMemo(() => routeOriginLabels(routes), [routes]);
  const byId = useMemo(() => new Map(deliveries.map((delivery) => [delivery.id, delivery])), [deliveries]);
  const byRoute = useMemo(() => new Map(routes.map((route) => [route.id, route])), [routes]);
  const selected = byId.get(selectedId);
  const selectedRoute = selected && byRoute.get(selected.route_id);
  const selectedDeparture = departures.find((wave) => wave.id === selectedRoute?.departure_id);
  const selectedNumber = selectedDeparture?.number ?? 1;
  const selectedGroup = groups.find((group) => group.entries.some(({ delivery }) => delivery.id === selectedId));
  const selectedPosition = selectedGroup ? selectedGroup.entries.findIndex(({ delivery }) => delivery.id === selectedId) + 1 : null;
  const selectedHistory = requests.filter((request) => request.delivery_id === selectedId);
  const requestedIds = useMemo(() => new Set(requests.filter((request) => request.status === 'pending').map((request) => request.delivery_id)), [requests]);
  const pendingReviews = requests.filter((request) => request.status === 'pending' && (!owner || request.driver_id === owner));
  const displayDriver = (id: string) => people.find((person) => person.id === id)?.name ?? 'Motorista';

  const load = useCallback(async () => {
    try {
      const [waves, moves] = await Promise.all([
        allRows<DeliveryDeparture>('delivery_departures'),
        allRows<DepartureRequest>('delivery_departure_requests'),
      ]);
      setDepartures(waves);
      onDeparturesChange?.(waves, profile.id);
      setRequests(moves.sort((a, b) => b.created_at.localeCompare(a.created_at)));
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, [onDeparturesChange, profile.id]);
  useEffect(() => {
    if (!active || dirty) return;
    const initial = window.setTimeout(() => void load(), 0);
    function synchronize() {
      if (document.visibilityState !== 'visible') return;
      void load();
      if (!manager) void onRefresh();
    }
    const timer = window.setInterval(synchronize, 30_000);
    window.addEventListener('focus', synchronize);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.removeEventListener('focus', synchronize);
    };
  }, [load, onRefresh, manager, active, dirty]);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => { if (dirty) onDirtyChange?.(false); };
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const activeGroups = groups.filter((group) => group.future === (tab === 'future') && (!owner || group.driverId === owner));
  const matching = activeGroups.filter((group) => !chosen || chosen === group.key).map((group) => ({
    ...group, visibleEntries: group.entries.filter((entry) => (manager || confirmedRoutes.has(entry.route.id)) && matchesDelivery(entry, query, status, date)),
  }));
  const total = matching.reduce((count, group) => count + group.visibleEntries.length, 0);
  let remaining = limit;
  const currentGroups = editing ? [{ ...editing.group, visibleEntries: editing.ids.map((id) => editing.entries.get(id)!) }] : matching.flatMap((group) => {
    if (!group.visibleEntries.length || remaining <= 0) return [];
    const entries = group.visibleEntries.slice(0, remaining);
    remaining -= entries.length;
    return [{ ...group, visibleEntries: entries }];
  });
  const hasFilters = !!(query.trim() || status || date);
  const changedOrder = editing?.ids.some((id, index) => id !== editing.original[index]);

  function startOrder(group: DepartureGroup) {
    if (hasFilters || orders == null) return;
    const ids = group.entries.map(({ delivery }) => delivery.id);
    const editable = editableDepartureDeliveries(group.entries);
    if (editable.size < 2) return;
    setMessage('');
    setOrderError('');
    setEditing({ discardRevision, group, ids, original: ids, entries: new Map(group.entries.map((entry) => [entry.delivery.id, entry])),
      versions: departureRouteVersions(group.entries), editable });
  }
  function moveOrder(id: string, target: string) {
    if (busy) return;
    setEditing((current) => current && { ...current, ids: moveDepartureDelivery(current.ids, id, target, current.editable) });
  }
  async function saveOrder() {
    if (!editing || busy || !changedOrder) return;
    setBusy(true);
    setOrderError('');
    try {
      await rpc('save_departure_order', {
        p_date: editing.group.date, p_departure: editing.group.plan?.id ?? null, p_versions: editing.versions, p_ids: editing.ids,
      });
      await onRefresh();
      setEditing(null);
      setMessage('Sequência da saída salva.');
    } catch (problem) {
      setOrderError((problem as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function moveBlocked({ delivery, route }: DepartureEntry, number: number) {
    if (readOnlyPilot && !pilotConnected) return offlineDepartureMessage;
    if (!available) return 'Não foi possível consultar as saídas.';
    if (delivery.status !== 'pending') return 'Somente entregas pendentes podem mudar de saída.';
    if (route.state !== 'planned') return 'A rota já foi iniciada ou encerrada.';
    if (manager && !people.some((person) => person.id === route.driver_id && person.active && person.role === 'driver'))
      return 'O motorista responsável está inativo ou indisponível.';
    if (number >= 99) return 'A última saída já foi atingida.';
    if (requestedIds.has(delivery.id)) return 'Já existe uma solicitação pendente para esta entrega.';
    if (departures.some((wave) => wave.driver_id === route.driver_id && wave.planned_date === route.planned_date
      && wave.number === number + 1 && wave.released_at)) return 'A próxima saída já foi liberada.';
    return '';
  }
  function askForNext(entry: DepartureEntry, number: number) {
    if (moveBlocked(entry, number)) return;
    setSelectedId(entry.delivery.id);
    setError('');
    setOperation({ kind: 'move', routeId: entry.route.id, version: entry.route.version, number });
  }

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
      if (operation.kind === 'move') {
        if (!selected) throw new Error('Entrega indisponível. Atualize a lista.');
        if (readOnlyPilot && !pilotConnected) throw new Error(offlineDepartureMessage);
        await rpc('move_delivery_to_next_departure', {
          p_delivery: selected.id, p_source: operation.routeId, p_version: operation.version, p_reason: reason,
        });
        setMessage(`Entrega movida para a ${departureLabel(operation.number + 1)}.`);
        setSelectedId('');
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
  const detailMoveBlocked = selected && selectedRoute
    ? moveBlocked({ delivery: selected, route: selectedRoute }, selectedNumber) : '';
  const title = operation?.kind === 'move'
    ? 'Próxima saída'
    : operation?.kind === 'review' ? operation.approve ? 'Aprovar solicitação' : 'Rejeitar solicitação'
      : operation?.kind === 'release' ? `Liberar ${departureLabel(operation.departure.number)}` : 'Detalhes da entrega';

  return (
    <section className="departure-board" aria-labelledby="departure-heading">
      {!manager && confirmationLoaded && !editing && <DriverDepartureDashboard groups={activeGroups} onMap={onOpenMap} confirmed={confirmedRoutes} onConfirm={confirmRoute}
        onEdit={(group) => { startOrder(group); document.getElementById("departure-heading")?.scrollIntoView({ behavior: "smooth" }); }}
        onMove={(group) => { setChosen(group.key); document.getElementById("departure-heading")?.scrollIntoView({ behavior: "smooth" }); }} /> }
      {(manager || (confirmationLoaded && confirmedRouteIds.length > 0)) && !editing && <div className="driver-route-toolbar">
        <h2 id="departure-heading">Entregas por saída</h2>
        <div className="driver-view-buttons" role="group" aria-label="Etapa das entregas">
          <button type="button" className="btn secondary" aria-pressed={tab === 'current'} onClick={() => { setTab('current'); setChosen(''); setLimit(pageSize); }}>
            Entregas da saída atual
          </button>
          <button type="button" className="btn secondary" aria-pressed={tab === 'future'} onClick={() => { setTab('future'); setChosen(''); setLimit(pageSize); }}>
            Próximas saídas
          </button>
          {onOpenMap && <button type="button" className="btn secondary" onClick={() => {
            const preferred = activeGroups.find((group) => group.key === chosen)
              ?? matching.find((group) => group.visibleEntries.length > 0);
            onOpenMap(preferred?.key ?? activeGroups[0]?.key ?? '');
          }}><MapIcon size={17} aria-hidden="true" /> Ver mapa</button>}
        </div>
      </div>}
      {(manager || (confirmationLoaded && confirmedRouteIds.length > 0)) && !editing && <div className="departure-filters">
        <Field label="Buscar entregas">
          <span className="departure-search"><Search size={16} aria-hidden="true" /><input value={query} placeholder="Cliente, pedido, NF ou CEP" onChange={(event) => { setQuery(event.target.value); setLimit(pageSize); }} /></span>
        </Field>
        <Field label="Status da entrega"><select value={status} onChange={(event) => { setStatus(event.target.value as Status | ''); setLimit(pageSize); }}>
          <option value="">Todos</option>
          {Object.entries(statusLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></Field>
        <Field label="Data da entrega"><input type="date" value={date} onChange={(event) => {
          setDate(event.target.value); onDateChange?.(event.target.value); setLimit(pageSize);
        }} /></Field>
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
      </div>}
      {available === false && <p className="notice warning">O controle de saídas está indisponível. Confira a conexão e a migration 007.</p>}
      {!manager && orders == null && <p className="muted">A organização entre rotas exige a migration 008.</p>}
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
      {editing ? <div className="panel departure-order-tools">
        <div>
          <h2 id="departure-heading">Organizar entregas · {departureLabel(editing.group.number)}</h2>
          <p>{editing.ids.length} entregas na sequência completa. Use arrastar, Subir ou Descer.</p>
        </div>
        <div className="actions">
          <button type="button" className="btn secondary" disabled={busy} onClick={() => { setEditing(null); setOrderError(''); }}>Cancelar</button>
          <button type="button" className="btn primary" disabled={busy || !changedOrder} onClick={() => void saveOrder()}>{busy ? 'Salvando…' : 'Salvar sequência'}</button>
        </div>
        {orderError && <p className="notice error" role="alert">{orderError}</p>}
      </div> : <>
        {(manager || confirmedRouteIds.length > 0) && <p className="muted" aria-live="polite">{Math.min(limit, total)} de {total} entregas</p>}
        {!manager && hasFilters && <p className="muted">Limpe os filtros de busca, status e data para organizar a saída completa.</p>}
      </>}
      {(manager || confirmationLoaded) && currentGroups.map((group) => {
        const positions = new Map((editing?.ids ?? group.entries.map(({ delivery }) => delivery.id)).map((id, index) => [id, index + 1]));
        const movable = editing ? editing.ids.filter((id) => editing.editable.has(id)) : [];
        const canOrganize = !readOnlyPilot && !manager && orders != null && !editing && !hasFilters && editableDepartureDeliveries(group.entries).size >= 2;
        return (
        <section key={group.key} className="departure-group">
          <header>
            <div>
              <h3>{departureLabel(group.number)} · {displayPlannedDate(group.date)}</h3>
              <p>{displayDriver(group.driverId)} · {group.entries.length} {group.entries.length === 1 ? 'entrega' : 'entregas'}</p>
            </div>
            {group.plan && <span className="badge planned">{group.plan.released_at ? 'Aprovada e liberada' : 'Aprovada · Aguardando liberação'}</span>}
            {!readOnlyPilot && manager && group.plan && !group.plan.released_at && <button className="btn secondary small" onClick={() => setOperation({ kind: 'release', departure: group.plan! })}>Liberar saída</button>}
            {canOrganize && <button type="button" className="btn secondary" onClick={() => startOrder(group)}>Organizar entregas</button>}
          </header>
          <div className="driver-route-grid">
            {group.visibleEntries.map((entry) => {
              const { delivery, route } = entry;
              const index = movable.indexOf(delivery.id);
              const before = movable[index - 1];
              const after = index >= 0 ? movable[index + 1] : undefined;
              const canDrag = !!editing && index >= 0 && !busy;
              const requested = requestedIds.has(delivery.id);
              const blocked = editing ? '' : moveBlocked(entry, group.number);
              const showDetails = () => { setSelectedId(delivery.id); setError(''); };
              return <article key={delivery.id} className={`driver-route-card departure-card${canDrag ? ' movable' : ''}`}
                data-delivery-id={delivery.id} draggable={canDrag}
                onDragStart={(event) => {
                  if (!canDrag) return;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', delivery.id);
                  setDragged(delivery.id);
                }}
                onDragEnd={() => setDragged(undefined)}
                onDragOver={(event) => { if (canDrag && dragged) event.preventDefault(); }}
                onDrop={(event) => {
                  if (!canDrag || !dragged) return;
                  event.preventDefault();
                  moveOrder(dragged, delivery.id);
                  setDragged(undefined);
                }}>
                <span className="departure-card-top"><strong>{delivery.customer}</strong><DeliveryStatus status={delivery.status} /></span>
                <span>Pedido {delivery.order_number || '—'} · NF {delivery.invoice_number || '—'}</span>
                <span className="departure-origin"><strong>Rota de origem</strong> {originLabels.get(route.id)} · Posição {positions.get(delivery.id)}</span>
                <span className="departure-address"><MapPin size={16} aria-hidden="true" /> <span>{delivery.address}<br />
                  {delivery.district || 'Bairro não informado'} · {delivery.city}/{delivery.state} · {displayCep(delivery.postal_code)}</span></span>
                <span className="departure-card-date"><CalendarDays size={15} aria-hidden="true" /> {departureLabel(group.number)} · {displayPlannedDate(delivery.scheduled_date || route.planned_date)}</span>
                {!route.released && <span className="muted">Rota aguardando liberação</span>}
                {requested && <span className="departure-requested">Mudança solicitada</span>}
                {editing ? <div className="departure-card-actions">
                  {index < 0 ? <span className="muted">Posição fixa</span> : <>
                    <GripVertical size={17} aria-hidden="true" />
                    <button type="button" className="btn secondary small" disabled={busy || !before} onClick={() => moveOrder(delivery.id, before)}><ArrowUp size={14} /> Subir</button>
                    <button type="button" className="btn secondary small" disabled={busy || !after} onClick={() => moveOrder(delivery.id, after!)}><ArrowDown size={14} /> Descer</button>
                  </>}
                </div> : <div className="departure-card-actions">
                  <button type="button" className="btn secondary small" onClick={showDetails}>Ver entrega</button>
                  <button type="button" className="btn secondary small" disabled={!!blocked}
                    aria-describedby={blocked ? `move-blocked-${delivery.id}` : undefined}
                    onClick={() => askForNext(entry, group.number)}>Próxima saída</button>
                </div>}
                {blocked && <small className="muted" id={`move-blocked-${delivery.id}`}>{blocked}</small>}
              </article>;
            })}
          </div>
        </section>
        );
      })}
      {(manager || (confirmationLoaded && confirmedRouteIds.length > 0)) && !editing && !total && <Empty title={tab === 'future' ? 'Nenhuma próxima saída encontrada' : 'Nenhuma entrega encontrada'}
        text={query || status || date || owner ? 'Ajuste a busca ou os filtros.' : tab === 'future' ? 'As entregas remanejadas aparecem aqui.' : 'Confira as próximas saídas ou aguarde novas entregas liberadas.'} />}
      {(manager || (confirmationLoaded && confirmedRouteIds.length > 0)) && !editing && total > limit && <button type="button" className="btn secondary" onClick={() => setLimit(limit + pageSize)}>Mostrar mais entregas</button>}

      {(operation || (selected && selectedRoute)) && <Modal key={operation?.kind ?? selectedId} title={title} onClose={closeDialog}>
        {operation ? <form key={operation.kind} onSubmit={confirmOperation}>
          {operation.kind === 'move' && selectedRoute && selected && <>
            <dl className="departure-detail">
              <div><dt>Motorista responsável</dt><dd>{selectedRoute.driver_id === profile.id ? profile.name : displayDriver(selectedRoute.driver_id)}</dd></div>
              <div><dt>Cliente</dt><dd>{selected.customer}</dd></div>
              <div><dt>Pedido e NF</dt><dd>{selected.order_number || '—'} · {selected.invoice_number || '—'}</dd></div>
              <div><dt>Rota de origem</dt><dd>{originLabels.get(selectedRoute.id)}</dd></div>
              <div><dt>Endereço e CEP</dt><dd>{selected.address} · {displayCep(selected.postal_code)}</dd></div>
              <div><dt>Saída atual</dt><dd>{departureLabel(operation.number)}</dd></div>
              <div><dt>Saída de destino</dt><dd>{departureLabel(operation.number + 1)}</dd></div>
            </dl>
          </>}
          {operation.kind === 'review' && <p>{displayDriver(operation.request.driver_id)} · {departureLabel(operation.request.target_number)} · {operation.request.reason}</p>}
          {operation.kind === 'release' ? <p>Confirme a liberação das entregas de {displayDriver(operation.departure.driver_id)} em {displayPlannedDate(operation.departure.planned_date)}.</p>
            : <Field label={operation.kind === 'move' ? 'Motivo (opcional)' : operation.approve ? 'Observação opcional' : 'Motivo'}>
              <textarea name="reason" rows={3} minLength={operation.kind === 'review' && !operation.approve ? 5 : undefined} maxLength={1000}
                required={operation.kind === 'review' && !operation.approve} />
            </Field>}
          {error && <p className="notice error" role="alert">{error}</p>}
          {readOnlyPilot && operation.kind === 'move' && !pilotConnected && <p className="notice warning">{offlineDepartureMessage}</p>}
          <div className="actions">
            <button type="button" className="btn secondary" onClick={closeDialog} disabled={busy}>Voltar</button>
            <button className="btn primary" disabled={busy || (readOnlyPilot && operation.kind === 'move' && !pilotConnected)}>{busy ? 'Salvando…' : operation.kind === 'move' ? 'Confirmar mudança de saída' : 'Confirmar'}</button>
          </div>
        </form> : selected && selectedRoute && <>
          <h3>{selected.customer}</h3>
          <DeliveryInformation delivery={selected} />
          <dl className="departure-detail">
            <div><dt>Rota</dt><dd>{selectedRoute.name}{!selectedRoute.released && ' · Aguardando liberação'}</dd></div>
            <div><dt>Rota de origem</dt><dd>{originLabels.get(selectedRoute.id)}</dd></div>
            <div><dt>Saída</dt><dd>{departureLabel(selectedNumber)}</dd></div>
            <div><dt>Posição na sequência</dt><dd>{selectedPosition ?? '—'}</dd></div>
            <div><dt>Data prevista</dt><dd>{displayPlannedDate(selected.scheduled_date || selectedRoute.planned_date)}</dd></div>
            <div><dt>Observações</dt><dd>{selected.notes || 'Sem observações'}</dd></div>
          </dl>
          <DeliveryHistory key={selected.id} id={selected.id} people={people} />
          {!!selectedHistory.length && <details className="departure-history" open={selectedHistory.some((request) => request.status === 'pending')}>
            <summary>Histórico de mudanças de saída</summary>
            <ul>{selectedHistory.map((request) => <li key={request.id}>
              <strong>{requestLabel[request.status]} · {departureLabel(request.target_number)}</strong>
              {(request.reason || request.review_note) && <p>{[request.reason, request.review_note].filter(Boolean).join(' · ')}</p>}
            </li>)}</ul>
          </details>}
          <div className="actions">
            {(!detailMoveBlocked || readOnlyPilot) && <button className="btn secondary" disabled={!!detailMoveBlocked}
              aria-describedby={detailMoveBlocked ? 'departure-detail-move-blocked' : undefined}
              onClick={() => askForNext({ delivery: selected, route: selectedRoute }, selectedNumber)}>Próxima saída</button>}
            {readOnlyPilot && detailMoveBlocked && <small className="muted" id="departure-detail-move-blocked">{detailMoveBlocked}</small>}
          </div>
        </>}
      </Modal>}
    </section>
  );
}
