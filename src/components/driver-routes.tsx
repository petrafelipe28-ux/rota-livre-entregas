'use client';

import { useEffect, useRef } from 'react';
import { CalendarDays, ChevronDown, ChevronRight, List, Map, MapPin, PanelsTopLeft } from 'lucide-react';
import { displayPlannedDate } from '@/lib/delivery-display';
import type { DriverRoute } from '@/lib/driver-routes';
import { routeLabel } from '@/lib/types';
import DeliveryInformation from './delivery-information';
import { Empty } from './ui';

type View = 'cards' | 'list';

function RouteCardInfo({ entry }: { entry: DriverRoute }) {
  const { route, deliveries, label } = entry;
  const planned = displayPlannedDate(route.planned_date);
  const pending = deliveries.filter((delivery) => delivery.status === 'pending').length;
  const complete = deliveries.filter((delivery) => delivery.status === 'delivered').length;
  return (
    <>
      <span className="driver-route-name">
        <strong>{label}</strong>
        <span className={`badge ${route.state}`}>{routeLabel[route.state]}</span>
      </span>
      <span className="driver-route-region">
        <MapPin size={17} aria-hidden="true" /> {route.region || 'Região não informada'}
      </span>
      <span className="driver-route-counts">
        <span><b>{deliveries.length}</b> no total</span>
        <span><b>{pending}</b> pendentes</span>
        <span><b>{complete}</b> concluídas</span>
      </span>
      {planned && <span className="driver-route-date"><CalendarDays size={16} aria-hidden="true" /> {planned}</span>}
    </>
  );
}

export default function DriverRoutes({
  entries, view, onView, onOpen, filtered, activeGroup, onGroup,
}: {
  entries: DriverRoute[];
  view: View;
  onView: (view: View) => void;
  onOpen: (id: string, map?: boolean, deliveryId?: string) => void;
  filtered: boolean;
  activeGroup: number;
  onGroup: (group: number) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const groups = [...new Set(entries.map((entry) => entry.group))];
  const group = groups.includes(activeGroup) ? activeGroup : groups[0];
  const visible = entries.filter((entry) => entry.group === group);
  if (!entries.length) return (
    <Empty
      title={filtered ? 'Nenhuma rota para estes filtros' : 'Nenhuma rota disponível'}
      text={filtered ? 'Ajuste a busca ou os filtros.' : 'As rotas com entregas aparecerão após a liberação do gestor.'}
    />
  );
  return (
    <section className="driver-route-selection">
      <div className="driver-route-toolbar">
        <div>
          <h2 ref={heading} tabIndex={-1}>{view === 'list' ? 'Monte seu percurso' : 'Escolha por onde começar'}</h2>
          <p>{entries.length} {entries.length === 1 ? 'rota disponível' : 'rotas disponíveis'}</p>
        </div>
        <div className="driver-view-buttons" role="group" aria-label="Visualização das rotas">
          <button type="button" className="btn secondary" aria-pressed={view === 'cards'} onClick={() => onView('cards')}>
            <PanelsTopLeft size={17} aria-hidden="true" /> Cartões
          </button>
          <button type="button" className="btn secondary" aria-pressed={view === 'list'} onClick={() => onView('list')}>
            <List size={17} aria-hidden="true" /> Lista
          </button>
        </div>
      </div>
      {groups.length > 1 && (
        <label className="driver-route-group">
          Grupo de rotas
          <select value={group} onChange={(event) => onGroup(Number(event.target.value))}>
            {groups.map((value) => <option key={value} value={value}>Grupo {value}</option>)}
          </select>
        </label>
      )}
      {view === 'cards' ? (
        <div className="driver-route-grid">
          {visible.map((entry) => (
            <button key={entry.route.id} type="button" className="driver-route-card" onClick={() => onOpen(entry.route.id)}>
              <RouteCardInfo entry={entry} />
              <span className="driver-route-link">Conferir pedidos <ChevronRight size={17} aria-hidden="true" /></span>
            </button>
          ))}
        </div>
      ) : (
        <div className="driver-route-accordion">
          {visible.map((entry) => (
            <details key={entry.route.id}>
              <summary>
                <RouteCardInfo entry={entry} />
                <ChevronDown size={20} className="driver-route-disclosure" aria-hidden="true" />
              </summary>
              <div className="driver-route-orders">
                <div className="driver-route-actions">
                  <button type="button" className="btn secondary" onClick={() => onOpen(entry.route.id)}>
                    Conferir {entry.label}
                  </button>
                  <button type="button" className="btn secondary" onClick={() => onOpen(entry.route.id, true)}>
                    <Map size={17} aria-hidden="true" /> Mapa e sequência
                  </button>
                </div>
                <ol>
                  {entry.deliveries.map((delivery) => (
                    <li key={delivery.id}>
                      <strong>Parada {delivery.position} · {delivery.customer}</strong>
                      <DeliveryInformation delivery={delivery} />
                      <button type="button" className="text-btn" onClick={() => onOpen(entry.route.id, false, delivery.id)}>
                        Ver entrega <ChevronRight size={16} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
}
