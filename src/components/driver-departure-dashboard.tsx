'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, CalendarDays, ChevronLeft, ChevronRight, Map as MapIcon, Pencil, Route as RouteIcon, Truck } from 'lucide-react';
import { displayPlannedDate } from '@/lib/delivery-display';
import { departureLabel, type DepartureGroup } from '@/lib/delivery-departures';

const perPage = 5;
const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Read-only overview; all operational actions remain in DeliveryDepartures. */
export default function DriverDepartureDashboard({ groups, onMap, onEdit, onMove }: {
  groups: DepartureGroup[];
  onMap?: (key: string) => void;
  onEdit: (group: DepartureGroup) => void;
  onMove: (group: DepartureGroup) => void;
}) {
  const [selected, setSelected] = useState('');
  const [page, setPage] = useState(1);
  const current = groups.find((group) => group.key === selected) ?? groups[0];
  useEffect(() => { setPage(1); }, [current?.key]);
  const routes = useMemo(() => {
    if (!current) return [];
    const grouped = new Map<string, { label: string; entries: typeof current.entries }>();
    for (const entry of current.entries) {
      const key = entry.route.id;
      const item = grouped.get(key) ?? { label: entry.route.name, entries: [] };
      item.entries.push(entry);
      grouped.set(key, item);
    }
    return [...grouped.entries()].map(([id, value]) => ({ id, ...value }));
  }, [current]);
  const [selectedRoute, setSelectedRoute] = useState('');
  const route = routes.find((item) => item.id === selectedRoute) ?? routes[0];
  const entries = route?.entries ?? [];
  const totalPages = Math.max(1, Math.ceil(entries.length / perPage));
  const safePage = Math.min(page, totalPages);
  const visible = entries.slice((safePage - 1) * perPage, safePage * perPage);
  const amount = entries.reduce((sum, entry) => sum + (entry.delivery.order_amount ?? entry.delivery.invoice_amount ?? 0), 0);
  const limit = route?.entries[0]?.route.limit_cents;
  const percentage = limit && limit > 0 ? Math.round(amount / limit * 100) : null;
  if (!current) return null;
  return <section className="driver-overview" aria-label="Resumo das rotas do motorista">
    <div className="driver-overview-top">
      <div><h2>Minhas entregas</h2><p>Confira suas entregas e organize as saídas.</p></div>
      <div className="driver-overview-actions">
        {onMap && <button type="button" className="btn secondary" onClick={() => onMap(current.key)}><MapIcon size={17} /> Ver mapa</button>}
      </div>
    </div>
    {groups.length > 1 && <label className="driver-overview-choice">Saída
      <select value={current.key} onChange={(e) => { setSelected(e.target.value); setSelectedRoute(''); setPage(1); }}>
        {groups.map((group) => <option key={group.key} value={group.key}>{departureLabel(group.number)} · {displayPlannedDate(group.date)}</option>)}
      </select>
    </label>}
    <div className="driver-overview-routes" role="group" aria-label="Selecionar rota">
      {routes.map((item) => <button key={item.id} type="button" className={`driver-overview-route ${route?.id === item.id ? 'selected' : ''}`}
        aria-pressed={route?.id === item.id} onClick={() => { setSelectedRoute(item.id); setPage(1); }}>
        <span className="driver-overview-route-heading"><Truck size={23} /><strong>{item.label}</strong></span>
        <span>{item.entries.length} {item.entries.length === 1 ? 'pedido' : 'pedidos'}</span>
        {item.entries[0]?.route.limit_cents != null && item.entries[0].route.limit_cents! > 0 && (() => {
          const value = item.entries.reduce((sum, entry) => sum + (entry.delivery.order_amount ?? entry.delivery.invoice_amount ?? 0), 0);
          const percent = Math.round(value / item.entries[0].route.limit_cents! * 100);
          return <span className="driver-overview-capacity"><span className={percent <= 100 ? 'within' : 'exceeded'}>{percent <= 100 ? 'Dentro do limite' : 'Acima do limite'}</span>
            <span>{percent}% do limite</span><span className="driver-overview-meter"><span style={{ width: `${Math.min(100, percent)}%` }} /></span></span>;
        })()}
        <span className="driver-overview-money">{money(item.entries.reduce((sum, entry) => sum + (entry.delivery.order_amount ?? entry.delivery.invoice_amount ?? 0), 0))}<small>Valor da rota</small></span>
      </button>)}
    </div>
    {route && <div className="driver-overview-detail">
      <div className="driver-overview-detail-header">
        <div><h3>Pré-definição da {route.label}</h3><p>Sequência de paradas e detalhes das entregas · {displayPlannedDate(current.date)}</p>
          <span className="driver-overview-count">{entries.length} {entries.length === 1 ? 'parada' : 'paradas'}</span></div>
        <div className="driver-overview-actions">
          <button type="button" className="btn secondary" onClick={() => onEdit(current)}><Pencil size={16} /> Organizar sequência</button>
          <button type="button" className="btn secondary" onClick={() => onMove(current)}><ArrowLeftRight size={16} /> Trocar pedido de saída</button>
          {onMap && <button type="button" className="btn primary" onClick={() => onMap(current.key)}><RouteIcon size={16} /> Ver trajeto</button>}
        </div>
      </div>
      <div className="driver-overview-table-scroll">
        <table className="driver-overview-table"><thead><tr><th>#</th><th>Pedido</th><th>Cliente</th><th>NF</th><th>Endereço</th><th>Volumes</th><th>Valor</th></tr></thead>
          <tbody>{visible.map((entry, i) => <tr key={entry.delivery.id}>
            <td><span className="driver-overview-position">{(safePage - 1) * perPage + i + 1}</span></td>
            <td>{entry.delivery.order_number || '—'}</td><td>{entry.delivery.customer}</td><td>{entry.delivery.invoice_number || '—'}</td>
            <td>{[entry.delivery.address, entry.delivery.district].filter(Boolean).join(' · ')}</td>
            <td>{entry.delivery.volumes ?? '—'}</td>
            <td>{entry.delivery.order_amount != null || entry.delivery.invoice_amount != null ? money(entry.delivery.order_amount ?? entry.delivery.invoice_amount ?? 0) : '—'}</td>
          </tr>)}</tbody></table>
      </div>
      <div className="driver-overview-pagination"><span>Mostrando {entries.length ? (safePage - 1) * perPage + 1 : 0} a {Math.min(safePage * perPage, entries.length)} de {entries.length} pedidos</span>
        <div><button type="button" aria-label="Página anterior" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}><ChevronLeft size={18} /></button>
          <span>Página {safePage} de {totalPages}</span>
          <button type="button" aria-label="Próxima página" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}><ChevronRight size={18} /></button></div>
      </div>
      <p className="driver-overview-hint"><CalendarDays size={15} /> Para editar ou movimentar entregas, utilize as ações operacionais abaixo. As permissões e liberações continuam sendo verificadas pelo Rotas.</p>
    </div>}
  </section>;
}
