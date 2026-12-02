'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, MapPin, Pencil, RefreshCw, Scale, Users, Wallet } from 'lucide-react';
import { buildDepartureGroups, departureLabel, routeOriginLabels, type DepartureGroup } from '@/lib/delivery-departures';
import { displayPlannedDate } from '@/lib/delivery-display';
import {
  completeDriverOperation, displayCents, driverFinancialTotals, maxCargoCents, moneyCents, operationDrivers,
  type DriverOperationResponse,
} from '@/lib/driver-operation';
import { verifiedDeliveryCoordinates } from '@/lib/driver-routes';
import { isGuarulhosPilot } from '@/lib/guarulhos-pilot';
import NextWorkdayTransfer from './next-workday-transfer';
import { rpc } from '@/lib/supabase';
import type { Delivery, DriverOperationData, Profile, Route } from '@/lib/types';
import DeliveryInformation from './delivery-information';
import DriverDepartureSummary from './first-departure-summary';
import { PlanningMap } from './route-panel';
import { Busy, Empty, Field, Modal } from './ui';

const operationStatus = {
  idle: { label: 'Sem saídas programadas', style: 'planned' },
  held: { label: 'Aguardando liberação', style: 'planned' },
  released: { label: 'Liberada', style: 'planned' },
  in_progress: { label: 'Em operação', style: 'in_progress' },
  completed: { label: 'Concluída', style: 'completed' },
};

export function DriverCards({ summaries, open }: {
  summaries: ReturnType<typeof operationDrivers>;
  open: (id: string) => void;
}) {
  return (
    <section aria-labelledby="operation-drivers">
      <div className="section-label">
        <h2 id="operation-drivers">Motoristas da operação</h2>
        <span>{summaries.length} {summaries.length === 1 ? 'motorista' : 'motoristas'}</span>
      </div>
      {summaries.length ? <div className="operation-driver-grid">
        {summaries.map(({ person, deliveries, departures, status }) => (
          <button type="button" key={person.id} className="route-option operation-driver-card"
            aria-label={`Ver entregas no mapa de ${person.name}`} onClick={() => open(person.id)}>
            <span className="route-option-head">
              <span className="route-icon"><Users size={20} aria-hidden="true" /></span>
              <span className={`badge ${operationStatus[status].style}`}>{operationStatus[status].label}</span>
            </span>
            <strong>{person.name}</strong>
            <span className="operation-driver-counts">
              <span>{deliveries} {deliveries === 1 ? 'entrega atribuída' : 'entregas atribuídas'}</span>
              <span>{departures} {departures === 1 ? 'saída programada' : 'saídas programadas'}</span>
            </span>
            <span className="operation-driver-link">Ver entregas no mapa <ChevronRight size={16} aria-hidden="true" /></span>
          </button>
        ))}
      </div> : <Empty title="Nenhum motorista para exibir" text="Confira o cadastro de motoristas ativos ou ajuste os filtros." />}
    </section>
  );
}

function DepartureFinances({ group, operation, editLimit }: {
  group?: DepartureGroup;
  operation: DriverOperationData;
  editLimit: () => void;
}) {
  const totals = useMemo(() => driverFinancialTotals(group?.entries.map(({ delivery }) => delivery) ?? []), [group]);
  return (
    <section aria-label="Valores da saída">
      <div className="route-stats operation-finances">
        <div><span className="stat-icon teal-bg"><Scale size={21} aria-hidden="true" /></span><span>
          <small>Pedidos com valor diferente da NF</small>
          <strong>{totals.comparedOrders ? displayCents(totals.differentOrderTotal) : 'Valor não informado'}</strong>
        </span></div>
        <div><span className="stat-icon amber-bg"><Wallet size={21} aria-hidden="true" /></span><span>
          <small>Limite de valor transportado</small>
          <strong>{operation.limit_cents == null ? 'A definir' : displayCents(operation.limit_cents)}</strong>
        </span>
          <button type="button" className="icon-btn" aria-label="Configurar limite de valor transportado" onClick={editLimit}>
            <Pencil size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
      {!!group && <p className="muted operation-finance-note">Os dois totais podem representar a mesma mercadoria e devem ser lidos separadamente.</p>}
      {!!totals.issues.length && <details className="departure-history operation-fiscal-issues">
        <summary>{totals.issues.length} {totals.issues.length === 1 ? 'pendência fiscal para conferência' : 'pendências fiscais para conferência'}</summary>
        <ul>{totals.issues.map(({ label, reason }, index) => <li key={index}><strong>{label}</strong><p>{reason}</p></li>)}</ul>
      </details>}
    </section>
  );
}

export default function DriverOperation({ driver, routes, deliveries, date, active, back, openRoute, refresh }: {
  driver: Profile;
  routes: Route[];
  deliveries: Delivery[];
  date: string;
  active: boolean;
  back: () => void;
  openRoute: (route: Route) => void;
  refresh: () => Promise<void>;
}) {
  const [operation, setOperation] = useState<DriverOperationData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [groupKey, setGroupKey] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [limitForm, setLimitForm] = useState<{ version: number; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [firstDepartureNotice, setFirstDepartureNotice] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const sourceRoutes = operation?.routes ?? routes;
  const driverRoutes = useMemo(() => sourceRoutes.filter((route) => route.driver_id === driver.id && (!date || route.planned_date === date)), [sourceRoutes, driver.id, date]);
  const originLabels = useMemo(() => routeOriginLabels(sourceRoutes), [sourceRoutes]);
  const visibleToDriver = useMemo(() => new Set(operation?.visible_delivery_ids), [operation?.visible_delivery_ids]);
  const groups = useMemo(() => operation
    ? buildDepartureGroups(driverRoutes, operation.deliveries, operation.departures, driver.id, operation.orders, visibleToDriver)
    : [], [driverRoutes, driver.id, operation, visibleToDriver]);
  const group = groups.find((entry) => entry.key === groupKey) ?? groups.find((entry) => entry.date === groups.at(-1)?.date);
  const displayed = useMemo(() => group?.entries.map(({ delivery }, index) =>
    group.sequenceSource && visibleToDriver.has(delivery.id) ? { ...delivery, position: index + 1 } : delivery) ?? [], [group, visibleToDriver]);
  const detail = displayed.find((delivery) => delivery.id === selected);
  const selectedRoute = detail && driverRoutes.find((route) => route.id === detail.route_id);
  const sourceForNextDay = driverRoutes.find((route) => route.state === 'planned' && !route.released)
    ?? driverRoutes[0];
  useEffect(() => { if (active) heading.current?.focus(); }, [active]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    rpc('get_driver_operation', { p_driver: driver.id }).then((value: DriverOperationResponse) => {
      if (!current) return;
      setOperation(completeDriverOperation(value, driver.id, routes, deliveries));
      setLoadError('');
    }).catch(() => {
      if (!current) return;
      setOperation(null);
      setLoadError('Não foi possível consultar as saídas e a sequência. Confira a conexão e as migrations 008 e 009.');
    });
    return () => { current = false; };
  }, [active, driver.id, routes, deliveries, reload]);

  async function saveLimit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!limitForm || saving || !operation) return;
    const value = String(new FormData(event.currentTarget).get('limit') ?? '').trim();
    const cents = moneyCents(value.replace(',', '.'));
    if (value && (cents === null || cents > maxCargoCents)) {
      setFormError('Informe um valor não negativo em reais, com até duas casas decimais.');
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      await rpc('set_driver_cargo_limit', { p_driver: driver.id, p_version: limitForm.version, p_limit_cents: cents?.toString() ?? null });
      setOperation((current) => current && { ...current, limit_cents: cents === null ? null : Number(cents), limit_version: limitForm.version + 1 });
      setLimitForm(null);
      setReload((value) => value + 1);
    } catch (problem) {
      setFormError((problem as Error).message);
      setReload((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  if (!active) return null;
  return (
    <section className="route-detail operation-driver-detail" aria-labelledby="operation-driver-name">
      <button type="button" className="btn secondary driver-route-back" onClick={back}><ArrowLeft size={17} aria-hidden="true" /> Voltar aos motoristas</button>
      <div className="route-summary">
        <div><h2 ref={heading} tabIndex={-1} id="operation-driver-name">{driver.name}</h2>
          {group && <p>{departureLabel(group.number)} · {displayPlannedDate(group.date)}</p>}
        </div>
        <div className="operation-driver-controls">
          <button type="button" className="icon-btn refresh-btn" aria-label="Atualizar dados do motorista" onClick={() => void refresh()}><RefreshCw size={18} aria-hidden="true" /></button>
          {!!groups.length && <Field label="Data e saída">
            <select value={group?.key ?? ''} onChange={(event) => { setGroupKey(event.target.value); setSelected(null); }}>
              {groups.map((entry) => <option key={entry.key} value={entry.key}>{departureLabel(entry.number)} · {displayPlannedDate(entry.date)}</option>)}
            </select>
          </Field>}
          {!!driverRoutes.length && <Field label="Consultar rota vinculada">
            <select value="" onChange={(event) => {
              const route = driverRoutes.find((item) => item.id === event.target.value);
              if (route) openRoute(route);
            }}>
              <option value="" disabled>Escolha a rota</option>
              {driverRoutes.map((route) => <option key={route.id} value={route.id}>
                {originLabels.get(route.id)} · {route.name} · {displayPlannedDate(route.planned_date)}
              </option>)}
            </select>
          </Field>}
        </div>
      </div>
      {!isGuarulhosPilot() && sourceForNextDay && (
        <div className="next-day-driver-action">
          <NextWorkdayTransfer route={sourceForNextDay}
            items={deliveries.filter((delivery) => delivery.route_id === sourceForNextDay.id)}
            onRefresh={refresh} notify={setFirstDepartureNotice} createOnly />
          <span>A nova rota será a primeira saída planejada do próximo dia de trabalho.</span>
          {firstDepartureNotice && <p role="status" className="notice success">{firstDepartureNotice}</p>}
        </div>
      )}
      {loadError ? <div className="notice warning" role="alert">{loadError} <button type="button" className="text-btn" onClick={() => setReload((value) => value + 1)}>Tentar novamente</button></div>
        : !operation ? <Busy /> : <>
          <DriverDepartureSummary routes={operation.routes} deliveries={operation.deliveries} departures={operation.departures}
            driverId={driver.id} selectedDate={group?.date || date} driverName={driver.name} selectedNumber={group?.number} knownLimit={operation.limit_cents} />
          <DepartureFinances group={group} operation={operation} editLimit={() => {
            setFormError('');
            setLimitForm({ version: operation.limit_version, value: operation.limit_cents == null ? '' : (operation.limit_cents / 100).toFixed(2).replace('.', ',') });
          }} />
          {group ? <>
            <div className="section-label">
              <h2>Sequência das entregas</h2>
              <span>{group.sequenceSource === 'manual' ? 'Sequência manual salva'
                : group.sequenceSource === 'optimized' ? 'Sequência otimizada salva' : 'Posições salvas em cada rota'}</span>
            </div>
            <div className="planning-grid">
              <div className="stops-list">
                {displayed.map((delivery, index) => {
                  const route = group.entries[index].route;
                  return <article key={delivery.id} className={`stop-card${selected === delivery.id ? ' selected' : ''}`}>
                    <div className="stop-card-top">
                      <button type="button" className="stop-main" onClick={() => setSelected(delivery.id)} aria-pressed={selected === delivery.id}>
                        <span className="sequence-number">{delivery.position}</span>
                        <span><span className="stop-kicker">{group.sequenceSource && visibleToDriver.has(delivery.id) ? 'Parada' : 'Posição na rota'} {delivery.position}</span><strong>{delivery.customer}</strong></span>
                      </button>
                    </div>
                    <div className="stop-body">
                      <p className="muted">Rota de origem {originLabels.get(route.id)} · {departureLabel(group.number)}</p>
                      <DeliveryInformation delivery={delivery} />
                    </div>
                  </article>;
                })}
              </div>
              <div className="map-column">
                <PlanningMap items={displayed} selected={selected} onSelect={setSelected} centerSelected />
                {detail && selectedRoute && <div className="panel selected-detail">
                  <span className="eyebrow">{group.sequenceSource && visibleToDriver.has(detail.id) ? 'PARADA' : 'POSIÇÃO NA ROTA'} {detail.position}</span>
                  <h3>{detail.customer}</h3>
                  <p className="muted">Rota de origem {originLabels.get(selectedRoute.id)} · {departureLabel(group.number)}</p>
                  <DeliveryInformation delivery={detail} />
                  {!verifiedDeliveryCoordinates(detail) && <p className="text-warning"><MapPin size={14} aria-hidden="true" /> Endereço aguardando conferência do gestor</p>}
                  <div className="detail-actions"><button type="button" className="btn secondary" onClick={() => openRoute(selectedRoute)}>Consultar esta rota</button></div>
                </div>}
              </div>
            </div>
          </> : <Empty title="Nenhuma entrega neste período" text="As entregas atribuídas ao motorista aparecem aqui quando forem registradas." />}
        </>}
      {limitForm && <Modal title="Limite de valor transportado" onClose={() => { if (!saving) setLimitForm(null); }}>
        <form onSubmit={saveLimit}>
          <Field label="Limite em reais"><input name="limit" inputMode="decimal" defaultValue={limitForm.value} placeholder="A definir" /></Field>
          <p>O limite se aplica separadamente a cada saída do motorista quando as proteções financeiras 012/013 estão instaladas no banco. Campo em branco exibe “A definir”, sem estabelecer um teto financeiro. Na demonstração, nenhuma alteração é feita no Supabase.</p>
          {formError && <p className="notice warning" role="alert">{formError}</p>}
          <div className="actions"><button type="button" className="btn secondary" disabled={saving} onClick={() => setLimitForm(null)}>Cancelar</button>
            <button className="btn primary" disabled={saving}>{saving ? 'Salvando…' : 'Salvar limite'}</button></div>
        </form>
      </Modal>}
    </section>
  );
}
