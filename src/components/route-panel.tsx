'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  GripVertical,
  MapPin,
  Navigation,
  Package,
  CheckCircle2,
  ListOrdered,
  List,
  Play,
  RotateCcw,
  Save,
  ChevronRight,
  Clock,
  Phone,
  Map as MapIcon,
  History,
  AlertTriangle,
  Route as RouteIcon,
  Check,
  X,
} from 'lucide-react';
import type {
  Route,
  Delivery,
  Profile,
  Vehicle,
  Status,
  Event,
} from '@/lib/types';
import { statusLabel, routeLabel, eventLabel } from '@/lib/types';
import { reorder, selectSequence, nextDelivery } from '@/lib/sequence';
import { samePlanningDay, suggestRoute, verifiedDeliveryCoordinates } from '@/lib/driver-routes';
import { displayPlannedDate } from '@/lib/delivery-display';
import { rpc, db } from '@/lib/supabase';
import { isDemo } from '@/lib/demo';
import { Modal, Field, Empty, Busy } from './ui';
import DeliveryInformation from './delivery-information';
import NextWorkdayTransfer from './next-workday-transfer';
import { isGuarulhosPilot } from '@/lib/guarulhos-pilot';
const DeliveryMap = dynamic(() => import('./delivery-map'), {
  ssr: false,
  loading: () => (
    <div className="map-shell map-loading">
      <Busy />
    </div>
  ),
});
export { DeliveryMap as PlanningMap };
export default function RoutePanel({
  route,
  items,
  profile,
  drivers,
  vehicles,
  displayLabel,
  initialMap = true,
  initialDeliveryId,
  startBlocked = false,
  departureMap,
  planning,
  onRefresh,
  notify,
  onDirtyChange,
}: {
  route: Route;
  items: Delivery[];
  profile: Profile;
  drivers: Profile[];
  vehicles: Vehicle[];
  displayLabel?: string;
  initialMap?: boolean;
  initialDeliveryId?: string;
  startBlocked?: boolean;
  departureMap?: {
    items: Delivery[];
    label: string;
    routeLabels: ReadonlyMap<string, string>;
    releasedRoutes: ReadonlySet<string>;
    select: (id: string) => void;
    back: () => void;
    groupKey: string;
    groups: { key: string; label: string }[];
    changeGroup: (key: string) => void;
  };
  planning?: { routes: Route[]; deliveries: Delivery[] };
  onRefresh: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState(items),
    [sourceItems, setSourceItems] = useState(items),
    [selected, setSelected] = useState<string | null>(initialDeliveryId ?? null),
    [builder, setBuilder] = useState(false),
    [chosen, setChosen] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [mapVisible, setMapVisible] = useState(initialMap),
    [dragged, setDragged] = useState<string | null>(null);
  const [modal, setModal] = useState<
      'status' | 'address' | 'navigate' | 'history' | 'configure' | 'start' | 'regroup' | null
    >(null),
    [events, setEvents] = useState<Event[]>([]),
    [status, setStatus] = useState<Status>('delivered'),
    [formError, setFormError] = useState('');
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const listDetail = useRef<HTMLDivElement>(null);
  const reviewingDeparture = !!departureMap;
  const readOnlyPilot = isGuarulhosPilot();
  if (sourceItems !== items) {
    setSourceItems(items);
    setDraft(items);
    setBuilder(false);
    setChosen([]);
  }
  useEffect(() => {
    reviewHeading.current?.focus({ preventScroll: reviewingDeparture });
  }, [reviewingDeparture, initialDeliveryId]);
  useEffect(() => {
    if (selected && !mapVisible) listDetail.current?.focus();
  }, [selected, mapVisible]);
  const detail = draft.find((d) => d.id === selected),
    next = nextDelivery(draft),
    done = items.filter((d) => d.status === 'delivered').length;
  const changed = draft.some((d, i) => items[i]?.id !== d.id),
    editable = !readOnlyPilot && (departureMap ? route.released && route.state === 'planned'
      && items.every((item) => item.status === 'pending') : route.state !== 'completed');
  const departureItems = departureMap?.items;
  const mapItems = useMemo(() => {
    if (!departureItems) return draft;
    if (!changed) return departureItems;
    let cursor = 0;
    return departureItems.map((item) => {
      if (item.route_id !== route.id) return item;
      const edited = draft[cursor++];
      return edited ? { ...edited, position: item.position } : item;
    });
  }, [departureItems, changed, draft, route.id]);
  const localPositions = new Map(draft.map((delivery, index) => [delivery.id, index]));
  const nextStop = departureMap ? nextDelivery(mapItems.filter((delivery) => departureMap.releasedRoutes.has(delivery.route_id))) : next;
  function selectMapStop(id: string) {
    if (localPositions.has(id)) setSelected(id);
    else departureMap?.select(id);
  }
  const positionInMap = useMemo(() => new Map(mapItems.map((item) => [item.id, item.position])), [mapItems]);
  const moveTargets = detail?.status === 'pending' && planning && profile.role === 'manager'
    ? planning.routes.filter((target) => samePlanningDay(route, target))
    : [];
  const proposal = modal === 'regroup' && detail && planning
    ? suggestRoute(route, detail, planning.routes, planning.deliveries)
    : null;
  const moveAction = moveTargets.length > 0 && (
    <button className="btn secondary" disabled={busy || changed || builder} onClick={() => openModal('regroup')}>
      Revisar agrupamento
    </button>
  );
  const title = displayLabel ?? route.name;
  const routeStatus = <span className={`badge ${route.state}`}>{routeLabel[route.state]}</span>;
  const plannedDate = displayPlannedDate(route.planned_date);
  const canStart = !busy && !startBlocked && route.released && items.length > 0 && !changed && !builder;
  useEffect(() => {
    onDirtyChange(changed || builder);
    return () => onDirtyChange(false);
  }, [changed, builder, onDirtyChange]);
  useEffect(() => {
    if (!changed && !builder) return;
    const before = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, [changed, builder]);
  const pending = items.filter((d) =>
    ['pending', 'in_progress'].includes(d.status),
  ).length;
  async function act(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    setFormError('');
    try {
      await fn();
      setModal(null);
      await onRefresh();
      notify(success);
    } catch (e) {
      setFormError((e as Error).message);
      notify((e as Error).message, true);
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }
  function move(id: string, direction: number) {
    const current = draft.findIndex((d) => d.id === id);
    let target = current + direction;
    while (
      target >= 0 &&
      target < draft.length &&
      draft[target].status === 'delivered'
    )
      target += direction;
    if (target >= 0 && target < draft.length) {
      setBuilder(false);
      setChosen([]);
      setDraft(reorder(draft, id, target));
    }
  }
  function selectStop(id: string) {
    if (!editable || draft.find((d) => d.id === id)?.status === 'delivered')
      return;
    const newChosen = chosen.includes(id)
      ? chosen.filter((x) => x !== id)
      : [...chosen, id];
    setChosen(newChosen);
    setDraft(selectSequence(items, newChosen));
  }
  function beginBuilder() {
    setDraft(items);
    setChosen([]);
    setBuilder(true);
  }
  async function save() {
    await act(
      () =>
        rpc('reorder_deliveries', {
          p_route: route.id,
          p_version: route.version,
          p_ids: draft.map((d) => d.id),
        }),
      'Sua sequência foi salva.',
    );
  }
  function openModal(value: typeof modal) {
    setFormError('');
    setModal(value);
  }
  async function history() {
    openModal('history');
    setBusy(true);
    try {
      const { data, error } = await db()
        .from('events')
        .select('*')
        .eq('route_id', route.id)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw new Error('Não foi possível carregar o histórico da rota.');
      setEvents(data);
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function updateStatus(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!detail) return;
    const form = new FormData(e.currentTarget);
    await act(
      () =>
        rpc('set_delivery_status', {
          p_delivery: detail.id,
          p_version: route.version,
          p_status: status,
          p_notes: String(form.get('notes') ?? ''),
          p_scheduled_date: form.get('scheduled_date') || null,
        }),
      'Entrega atualizada.',
    );
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!detail) return;
    const form = new FormData(e.currentTarget);
    await act(
      () =>
        rpc('verify_address', {
          p_delivery: detail.id,
          p_version: route.version,
          p_address: form.get('address'),
          p_district: form.get('district'),
          p_city: form.get('city'),
          p_state: form.get('state'),
          p_postal_code: String(form.get('postal_code')).replace(/\D/g, ''),
          p_lat: Number(form.get('lat')),
          p_lng: Number(form.get('lng')),
        }),
      'Endereço e coordenadas conferidos.',
    );
  }
  function startRoute() {
    return act(
      () => rpc('start_route', { p_route: route.id, p_version: route.version }),
      'Rota iniciada. Boa viagem!',
    );
  }
  async function moveDelivery(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = new FormData(event.currentTarget).get('target');
    const target = moveTargets.find((candidate) => candidate.id === id);
    if (!detail || !target) return;
    await act(
      () => rpc('move_planned_delivery', {
        p_delivery: detail.id,
        p_source: route.id,
        p_source_version: route.version,
        p_target: target.id,
        p_target_version: target.version,
      }),
      'Entrega transferida para a rota escolhida.',
    );
  }
  async function configure(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    await act(
      () =>
        rpc('configure_route', {
          p_route: route.id,
          p_version: route.version,
          p_driver: form.get('driver_id'),
          p_vehicle: form.get('vehicle_id') || null,
          p_released: form.get('released') === 'on',
        }),
      'Atribuição e liberação atualizadas.',
    );
  }
  function navigate(provider: 'google' | 'waze') {
    if (!detail) return;
    if (isDemo()) {
      setModal(null);
      notify(
        `Simulação: abriria ${provider === 'google' ? 'Google Maps' : 'Waze'} para ${detail.customer}. Nenhum destino foi enviado.`,
      );
      return;
    }
    const destination =
      detail.address_verified && detail.lat !== null
        ? `${detail.lat},${detail.lng}`
        : [detail.address, detail.district, `${detail.city} - ${detail.state}`, detail.postal_code].filter(Boolean).join(', ');
    const url =
      provider === 'google'
        ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
        : `https://www.waze.com/ul?${detail.address_verified && detail.lat !== null ? 'll' : 'q'}=${encodeURIComponent(destination)}&navigate=yes`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setModal(null);
  }
  return (
    <div className={`route-detail${displayLabel ? ' driver-route-detail' : ''}`}>
      {!reviewingDeparture && <div className="route-summary">
        <div>
          {displayLabel ? (
            <><h1 ref={reviewHeading} tabIndex={-1}>{title}</h1>{routeStatus}</>
          ) : (
            <h2>{title} {routeStatus}</h2>
          )}
          <p>
            <MapPin size={15} aria-hidden="true" />
            <span>{route.region || 'Região não informada'}{plannedDate && ` · ${plannedDate}`}</span>
          </p>
        </div>
        <div className="route-summary-actions">
          <button className="btn secondary" onClick={history} disabled={reviewingDeparture && !route.released}>
            <History size={17} />
            <span>Histórico</span>
          </button>
          {!readOnlyPilot && profile.role === 'manager' && route.state === 'planned' && !route.departure_id && (
            <NextWorkdayTransfer route={route} items={items} onRefresh={onRefresh}
              notify={notify} disabled={busy || changed || builder} />
          )}
          {!readOnlyPilot && profile.role === 'manager' && route.state === 'planned' && !route.departure_id && (
            <button
              className="btn secondary"
              onClick={() => openModal('configure')}
            >
              Atribuição / liberar
            </button>
          )}
          {!readOnlyPilot && route.state === 'planned' && !displayLabel && (
            <button
              className="btn primary"
              disabled={!canStart}
              onClick={() => void startRoute()}
            >
              <Play size={17} />
              Iniciar esta rota
            </button>
          )}
        </div>
      </div>}
      {reviewingDeparture && <div className="route-summary-actions">
        <button className="btn secondary" onClick={history} disabled={!route.released}>
          <History size={17} /><span>Histórico</span>
        </button>
      </div>}
      {!route.released && (
        <div className="notice warning">
          <Clock size={17} /> Esta rota ainda aguarda liberação do gestor.
        </div>
      )}
      {!reviewingDeparture && <div className="route-stats">
        <div>
          <span className="stat-icon navy-bg">
            <RouteIcon size={21} />
          </span>
          <span>
            <small>Total de paradas</small>
            <strong>{items.length}</strong>
          </span>
        </div>
        <div>
          <span className="stat-icon teal-bg">
            <CheckCircle2 size={21} />
          </span>
          <span>
            <small>Entregues</small>
            <strong>{done}</strong>
          </span>
        </div>
        <div>
          <span className="stat-icon amber-bg">
            <Package size={21} />
          </span>
          <span>
            <small>A atender</small>
            <strong>{pending}</strong>
          </span>
        </div>
        <div className="progress-stat">
          <div>
            <span>Progresso da rota</span>
            <b>{items.length ? Math.round((done / items.length) * 100) : 0}%</b>
          </div>
          <progress value={done} max={items.length || 1} />
          <small>
            {
              items.filter(
                (d) => d.status === 'failed' || d.status === 'rescheduled',
              ).length
            }{' '}
            ocorrência(s)
          </small>
        </div>
      </div>}
      <div className="planning-toolbar">
        <div>
          <ListOrdered size={21} />
          <div>
            <h3>Monte seu percurso</h3>
            <p>
              {builder
                ? `${chosen.length} parada(s) escolhida(s). Toque na ordem em que deseja atender.`
                : 'Escolha pelo mapa ou reorganize os cartões. Você decide.'}
            </p>
          </div>
        </div>
        <div className="toolbar-actions">
          {profile.role === 'manager' && <button
            className={'btn ' + (mapVisible ? 'secondary' : 'primary')}
            onClick={() => setMapVisible(!mapVisible)}
          >
            {mapVisible ? <List size={17} /> : <MapIcon size={17} />}
            {mapVisible ? 'Lista' : 'Mostrar mapa'}
          </button>}
          {editable && !builder && !changed && (
            <button
              className="btn primary"
              onClick={beginBuilder}
              disabled={busy || !pending}
            >
              Escolher sequência
            </button>
          )}
          {(builder || changed) && (
            <>
              <button
                className="icon-btn"
                title="Descartar alterações"
                aria-label="Descartar alterações"
                disabled={busy}
                onClick={() => {
                  setDraft(items);
                  setBuilder(false);
                  setChosen([]);
                }}
              >
                <RotateCcw size={18} />
              </button>
              <button className="btn primary" onClick={save} disabled={busy}>
                {busy ? (
                  <Busy />
                ) : (
                  <>
                    <Save size={17} />
                    Salvar sequência
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
      {(changed || builder) && (
        <div className="notice info" role="status">
          Sequência em edição. Salve antes de iniciar uma rota, alterar status
          ou sair desta tela. As paradas concluídas mantêm sua posição.
        </div>
      )}
      <div className={'planning-grid ' + (!mapVisible ? 'list-only' : '')}>
        <div className="stops-panel panel">
          <div className="stops-title">
            <h3 ref={reviewingDeparture ? reviewHeading : undefined} tabIndex={reviewingDeparture ? -1 : undefined}>
              {departureMap ? 'Paradas da saída' : displayLabel ? 'Pedidos da rota' : 'Suas paradas'} <span>{mapItems.length}</span>
            </h3>
            <span className="muted">Ordem manual</span>
          </div>
          {!draft.length ? (
            <Empty
              title="Uma rota pronta para receber entregas"
              text={
                profile.role === 'manager'
                  ? 'Importe uma planilha ou XML para preencher esta rota.'
                  : 'Seu gestor ainda não adicionou entregas.'
              }
            />
          ) : (
            <div className="stops-list">
              {mapItems.map((d) => {
                const localIndex = localPositions.get(d.id);
                const editableStop = editable && localIndex !== undefined && d.status !== 'delivered';
                return (
                <article
                  key={d.id}
                  data-delivery-id={d.id}
                  className={
                    'stop-card ' +
                    (d.id === selected ? 'active ' : '') +
                    (d.id === nextStop?.id ? 'next-stop ' : '') +
                    (d.status === 'delivered' ? 'delivered' : '')
                  }
                  draggable={
                    editableStop && !builder && !busy
                  }
                  onDragStart={(e) => {
                    setDragged(d.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', d.id);
                  }}
                  onDragEnd={() => setDragged(null)}
                  onDragOver={(e) => {
                    if (editableStop && !builder) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragged && localIndex !== undefined && editableStop && !builder && !busy)
                      setDraft(reorder(draft, dragged, localIndex));
                    setDragged(null);
                  }}
                >
                  <div className="stop-card-top">
                    <button
                      className="stop-main"
                      onClick={() => selectMapStop(d.id)}
                      aria-label={`Detalhes da parada ${positionInMap.get(d.id) ?? d.position}: ${d.customer}`}
                    >
                      <span
                        className={
                          'sequence-number ' +
                          (d.id === nextStop?.id ? 'is-next' : '')
                        }
                      >
                        {d.status === 'delivered' ? (
                          <Check size={17} />
                        ) : (
                          positionInMap.get(d.id) ?? d.position
                        )}
                      </span>
                      <span>
                        <span className="stop-kicker">
                          {d.id === nextStop?.id
                            ? 'PRÓXIMA ENTREGA'
                            : `PARADA ${positionInMap.get(d.id) ?? d.position}`}
                        </span>
                        <strong>{d.customer}</strong>
                      </span>
                    </button>
                    {editableStop && !builder && (
                      <GripVertical
                        className="drag-handle"
                        size={18}
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="stop-body">
                    {departureMap && <p className="muted">Rota de origem {departureMap.routeLabels.get(d.route_id)} · {departureMap.label}</p>}
                    <DeliveryInformation delivery={d} />
                    {departureMap && !verifiedDeliveryCoordinates(d) && (
                      <p className="text-warning">Endereço aguardando conferência do gestor</p>
                    )}
                  </div>
                  <div className="stop-actions">
                    {builder && editableStop ? (
                      <button
                        className={
                          'btn small ' +
                          (chosen.includes(d.id) ? 'selected-btn' : 'secondary')
                        }
                        onClick={() => selectStop(d.id)}
                      >
                        {chosen.includes(d.id) ? (
                          <>
                            <CheckCircle2 size={16} />
                            Escolhida: {chosen.indexOf(d.id) + 1}ª
                          </>
                        ) : (
                          <>
                            Escolher parada
                            <ChevronRight size={16} />
                          </>
                        )}
                      </button>
                    ) : (
                      <button
                        className="text-btn"
                        onClick={() => selectMapStop(d.id)}
                      >
                        Ver entrega <ChevronRight size={15} />
                      </button>
                    )}
                    {editableStop && localIndex !== undefined && !builder && (
                      <span className="reorder-buttons">
                        <button
                          className="icon-btn"
                          aria-label={`Subir ${d.customer}`}
                          disabled={
                            busy ||
                            !draft
                              .slice(0, localIndex)
                              .some((x) => x.status !== 'delivered')
                          }
                          onClick={() => move(d.id, -1)}
                        >
                          <ArrowUp size={16} />
                        </button>
                        <button
                          className="icon-btn"
                          aria-label={`Descer ${d.customer}`}
                          disabled={
                            busy ||
                            !draft
                              .slice(localIndex + 1)
                              .some((x) => x.status !== 'delivered')
                          }
                          onClick={() => move(d.id, 1)}
                        >
                          <ArrowDown size={16} />
                        </button>
                      </span>
                    )}
                  </div>
                </article>
                );
              })}
            </div>
          )}
        </div>
        {mapVisible && (
          <div className="map-column">
            {departureMap && (
              <div className="driver-map-controls">
                <button type="button" className="btn secondary" onClick={departureMap.back}>
                  <ArrowLeft size={17} aria-hidden="true" /> Voltar às minhas entregas
                </button>
                <select aria-label="Selecionar saída no mapa" value={departureMap.groupKey} onChange={(event) => departureMap.changeGroup(event.target.value)}>
                  {departureMap.groups.map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}
                </select>
              </div>
            )}
            <DeliveryMap
              items={mapItems}
              selected={selected}
              onSelect={selectMapStop}
              nextId={nextStop?.id}
              centerSelected={!!departureMap}
            />
            {detail ? (
              <div className="panel selected-detail">
                <div className="detail-heading">
                  <span className="eyebrow">PARADA {positionInMap.get(detail.id) ?? detail.position}</span>
                  <button
                    className="icon-btn"
                    aria-label="Fechar detalhes"
                    onClick={() => setSelected(null)}
                  >
                    <X size={17} />
                  </button>
                </div>
                <h3>{detail.customer}</h3>
                {departureMap && <p className="muted">Rota de origem {displayLabel ?? route.name} · {departureMap.label}</p>}
                <DeliveryInformation delivery={detail} />
                <div className="detail-tags">
                  {detail.invoice_series && <span>Série {detail.invoice_series}</span>}
                  <span>{detail.weight ?? '—'} kg</span>
                </div>
                {detail.phone && (
                  <p className="detail-phone">
                    <Phone size={14} />
                    {detail.phone}
                  </p>
                )}
                {detail.nfe_key && (
                  <small className="fiscal-key">
                    Chave NF-e: {detail.nfe_key}
                  </small>
                )}
                {detail.notes && (
                  <div className="notice info">{detail.notes}</div>
                )}
                {!verifiedDeliveryCoordinates(detail) && (
                  <p className="text-warning">
                    <AlertTriangle size={14} /> Endereço aguardando conferência
                    do gestor
                  </p>
                )}
                <div className="detail-actions">
                  {editable &&
                    detail.status !== 'delivered' &&
                    (builder ? (
                      <button
                        className="btn secondary"
                        onClick={() => selectStop(detail.id)}
                      >
                        {chosen.includes(detail.id)
                          ? 'Remover da seleção'
                          : 'Escolher na sequência'}
                      </button>
                    ) : (
                      <button
                        className="btn secondary"
                        disabled={busy}
                        onClick={() => {
                          const target = draft.findIndex(
                            (x) => x.status !== 'delivered',
                          );
                          setDraft(reorder(draft, detail.id, target));
                        }}
                      >
                        Colocar como próxima
                      </button>
                    ))}
                  <button
                    className="btn primary"
                    disabled={reviewingDeparture && (!route.released || !verifiedDeliveryCoordinates(detail))}
                    onClick={() => openModal('navigate')}
                  >
                    <Navigation size={16} />
                    Abrir GPS
                  </button>
                  {!readOnlyPilot && (!reviewingDeparture || route.released) && route.state === 'in_progress' &&
                    detail.status !== 'delivered' && (
                      <button
                        className="btn secondary"
                        disabled={changed || builder}
                        onClick={() => {
                          setStatus('delivered');
                          openModal('status');
                        }}
                      >
                        Atualizar entrega
                      </button>
                    )}
                  {profile.role === 'manager' && editable && detail.status !== 'delivered' && (
                    <button
                      className="text-btn"
                      disabled={changed || builder}
                      onClick={() => openModal('address')}
                    >
                      Conferir endereço
                    </button>
                  )}
                  {moveAction}
                </div>
              </div>
            ) : (
              <div className="panel map-tip">
                <span className="tip-icon">
                  <MapPin size={23} />
                </span>
                <div>
                  <h3>Você conhece o melhor caminho.</h3>
                  <p>
                    Toque em uma parada para ver os detalhes e escolher onde
                    começar. Sem estimativas de distância ou tempo.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {!mapVisible && detail && (
        <div className="panel list-detail" ref={listDetail} tabIndex={-1} aria-label="Detalhes da entrega">
          <div className="detail-heading">
            <h3>Parada {detail.position} · {detail.customer}</h3>
            <button className="icon-btn" aria-label="Fechar detalhes" onClick={() => setSelected(null)}>
              <X size={17} />
            </button>
          </div>
          <DeliveryInformation delivery={detail} />
          <div className="detail-actions">
            <button
              className="btn primary"
              onClick={() => openModal('navigate')}
            >
              <Navigation size={16} />
              Abrir GPS
            </button>
            {!readOnlyPilot && route.state === 'in_progress' && detail.status !== 'delivered' && (
              <button
                className="btn secondary"
                disabled={changed || builder}
                onClick={() => openModal('status')}
              >
                Atualizar entrega
              </button>
            )}
            {profile.role === 'manager' && editable && detail.status !== 'delivered' && (
              <button
                className="btn secondary"
                disabled={changed || builder}
                onClick={() => openModal('address')}
              >
                Conferir endereço
              </button>
            )}
            {moveAction}
          </div>
        </div>
      )}
      {!readOnlyPilot && displayLabel && route.state === 'planned' && (
        <div className="driver-start">
          {startBlocked && <p>Conclua a rota em andamento para iniciar outra.</p>}
          <button className="btn primary" disabled={!canStart} onClick={() => openModal('start')}>
            <Play size={17} aria-hidden="true" /> Iniciar {title}
          </button>
        </div>
      )}
      {modal && (
        <Modal
          title={
            {
              status: 'Registrar atualização',
              address: 'Conferir endereço e coordenadas',
              navigate: 'Abrir navegação',
              history: 'Histórico da rota',
              configure: 'Atribuição e liberação',
              start: `Iniciar ${title}`,
              regroup: 'Revisar agrupamento',
            }[modal]
          }
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          {formError && (
            <p className="notice error" role="alert">
              {formError}
            </p>
          )}
          {modal === 'start' && (
            <>
              <p>Confirma o início da {title} com {items.length} entregas na sequência exibida?</p>
              <div className="actions">
                <button className="btn secondary" disabled={busy} onClick={() => setModal(null)}>Voltar à conferência</button>
                <button className="btn primary" disabled={!canStart} onClick={() => void startRoute()}>Confirmar início</button>
              </div>
            </>
          )}
          {modal === 'regroup' && detail && (
            <form onSubmit={moveDelivery}>
              <p>{detail.customer} · {detail.district || detail.city}</p>
              <p className="notice info">
                {proposal ? `Sugestão por proximidade: ${proposal.name}. Confira antes de mover.`
                  : 'Sem evidência suficiente para sugerir uma rota. Confira os endereços antes de escolher.'}
              </p>
              <Field label="Rota de destino">
                <select name="target" required defaultValue={proposal?.id ?? ''}>
                  <option value="">Selecione uma rota</option>
                  {moveTargets.map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.name} · {target.region || 'Região não informada'} · {target.released ? 'Liberada' : 'Não liberada'}
                    </option>
                  ))}
                </select>
              </Field>
              <p>A entrega vai para o fim da rota escolhida. A liberação das rotas segue como está.</p>
              <button className="btn primary" disabled={busy}>{busy ? <Busy /> : 'Confirmar transferência'}</button>
            </form>
          )}
          {modal === 'navigate' && detail && (
            <>
              <h3>{detail.customer}</h3>
              <p>
                {detail.address}, {detail.city} / {detail.state}
              </p>
              <div className="notice warning">
                {isDemo() ? (
                  'Demonstração: os botões abaixo simulam a navegação. Nenhum aplicativo externo será aberto e nenhum destino fictício será enviado.'
                ) : (
                  <>
                    Ao continuar, você autoriza o envio deste destino ao
                    aplicativo escolhido. Ele aplicará sua própria política de
                    privacidade. Nenhuma localização atual é coletada pelo Rota
                    Livre.
                  </>
                )}
              </div>
              <div className="actions">
                <button
                  className="btn secondary"
                  onClick={() => navigate('waze')}
                >
                  Continuar no Waze
                </button>
                <button
                  className="btn primary"
                  onClick={() => navigate('google')}
                >
                  Continuar no Google Maps
                </button>
              </div>
            </>
          )}
          {modal === 'status' && detail && (
            <form onSubmit={updateStatus}>
              <h3>{detail.customer}</h3>
              <Field label="Novo status">
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as Status)}
                >
                  {Object.entries(statusLabel).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Observações / ocorrência">
                <textarea
                  name="notes"
                  maxLength={2000}
                  required={status === 'failed' || status === 'rescheduled'}
                  minLength={
                    status === 'failed' || status === 'rescheduled'
                      ? 3
                      : undefined
                  }
                  placeholder="O que aconteceu nesta entrega?"
                />
              </Field>
              {status === 'rescheduled' && (
                <Field label="Nova data prevista">
                  <input type="date" name="scheduled_date" required />
                </Field>
              )}
              <p className="muted">
                Seu usuário, data e horário serão registrados no histórico. A
                conclusão trava a posição desta entrega.
              </p>
              <button className="btn primary" disabled={busy}>
                {busy ? <Busy /> : 'Salvar atualização'}
              </button>
            </form>
          )}
          {modal === 'address' && detail && (
            <form onSubmit={verify}>
              <div className="notice info">
                Use uma fonte autorizada e confira as coordenadas do local. Não
                há consulta automática de endereços.
              </div>
              <Field label="Endereço completo">
                <input
                  name="address"
                  defaultValue={detail.address}
                  required
                  minLength={5}
                  maxLength={500}
                />
              </Field>
              <div className="form-grid">
                <Field label="Bairro">
                  <input name="district" defaultValue={detail.district ?? ''} maxLength={150} />
                </Field>
                <Field label="Cidade">
                  <input name="city" defaultValue={detail.city} required />
                </Field>
                <Field label="UF">
                  <input
                    name="state"
                    defaultValue={detail.state}
                    required
                    minLength={2}
                    maxLength={2}
                    pattern="[A-Za-z]{2}"
                  />
                </Field>
                <Field label="CEP">
                  <input
                    name="postal_code"
                    defaultValue={detail.postal_code}
                    required
                    pattern="[0-9]{5}-?[0-9]{3}"
                  />
                </Field>
                <Field label="Latitude">
                  <input
                    type="number"
                    name="lat"
                    defaultValue={detail.lat ?? ''}
                    required
                    step="any"
                    min={-90}
                    max={90}
                  />
                </Field>
                <Field label="Longitude">
                  <input
                    type="number"
                    name="lng"
                    defaultValue={detail.lng ?? ''}
                    required
                    step="any"
                    min={-180}
                    max={180}
                  />
                </Field>
              </div>
              <button className="btn primary" disabled={busy}>
                {busy ? <Busy /> : 'Confirmar endereço e coordenadas'}
              </button>
            </form>
          )}
          {modal === 'configure' && (
            <form onSubmit={configure}>
              <Field label="Motorista responsável">
                <select name="driver_id" defaultValue={route.driver_id}>
                  {drivers
                    .filter((d) => d.active)
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Veículo">
                <select name="vehicle_id" defaultValue={route.vehicle_id ?? ''}>
                  <option value="">Sem veículo</option>
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.plate} · {v.name}
                    </option>
                  ))}
                </select>
              </Field>
              <label className="checkbox-field">
                <input
                  type="checkbox"
                  name="released"
                  defaultChecked={route.released}
                />
                Liberar rota para o motorista
              </label>
              <button className="btn primary" disabled={busy}>
                {busy ? <Busy /> : 'Salvar atribuição'}
              </button>
            </form>
          )}
          {modal === 'history' &&
            (busy ? (
              <Busy />
            ) : events.length ? (
              <div className="timeline">
                {events.map((e) => (
                  <div key={e.id}>
                    <span className="timeline-dot" />
                    <strong>{eventLabel[e.kind] ?? e.kind}</strong>
                    <small>
                      {new Date(e.created_at).toLocaleString('pt-BR', {
                        timeZone: 'America/Sao_Paulo',
                      })}{' '}
                      · Brasília
                    </small>
                    <small>
                      Responsável:{' '}
                      {drivers.find((d) => d.id === e.actor_id)?.name ??
                        (e.actor_id === profile.id
                          ? profile.name
                          : 'Gestor da operação')}
                    </small>
                    {e.kind === 'status_changed' && (
                      <p>
                        {statusLabel[e.data.to as Status]}{' '}
                        {e.data.notes ? `· ${e.data.notes}` : ''}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">Nenhum evento registrado.</p>
            ))}
        </Modal>
      )}
    </div>
  );
}
