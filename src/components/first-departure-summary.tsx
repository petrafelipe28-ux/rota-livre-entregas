'use client';

import { useEffect, useMemo, useState } from 'react';
import { Package, Receipt, Route as RouteIcon } from 'lucide-react';
import { displayPlannedDate } from '@/lib/delivery-display';
import { displayCents } from '@/lib/driver-operation';
import { confirmedSummaries, invoiceCents, type DepartureFinancialSummary } from '@/lib/first-departure-summary';
import { rpc } from '@/lib/supabase';
import type { Delivery, DeliveryDeparture, Profile, Route } from '@/lib/types';

type Props = {
  routes: Route[]; deliveries: Delivery[]; departures: DeliveryDeparture[];
  driverId?: string; driverName?: string; people?: Profile[]; selectedDate?: string;
  selectedNumber?: number; knownLimit?: number | null;
};

export default function DriverDepartureSummary({ routes, deliveries, departures, driverId, driverName, people,
  selectedDate, selectedNumber, knownLimit }: Props) {
  const scoped = useMemo(() => routes.filter(r => (!driverId || r.driver_id === driverId) &&
    (!selectedDate || r.planned_date === selectedDate)), [routes, driverId, selectedDate]);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ routes: Route[]; limit?: number | null; attempt: number; summaries: Record<string, DepartureFinancialSummary[] | null> }>();
  const remote = loaded && loaded.routes === scoped && loaded.limit === knownLimit && loaded.attempt === attempt ? loaded.summaries : {};
  useEffect(() => {
    let active = true;

    const keys = new Set(scoped.map(r => JSON.stringify([r.driver_id, r.planned_date])));
    void Promise.all([...keys].map(async key => {
      const [id, date] = JSON.parse(key);
      try {
        const result = await rpc('get_departure_financial_summaries', { p_driver: id, p_date: date });
        return [key, confirmedSummaries(result)] as const;
      } catch { return [key, null] as const; }
    })).then(entries => { if (active) setLoaded({ routes: scoped, limit: knownLimit, attempt, summaries: Object.fromEntries(entries) }); });
    return () => { active = false; };
  }, [scoped, knownLimit, attempt]);

  const numbers = new Map(departures.map(w => [w.id, w.number]));
  const routeNumbers = new Map(scoped.map(r => [r.id, r.departure_id ? numbers.get(r.departure_id) : 1]));
  const rows = deliveries.filter(d => routeNumbers.has(d.route_id));
  const groups = new Map<number, Delivery[]>();
  for (const n of routeNumbers.values()) if (n !== undefined) groups.set(n, []);
  for (const d of rows) {
    const n = routeNumbers.get(d.route_id);
    if (n !== undefined) groups.get(n)?.push(d);
  }
  const dates = scoped.map(r => r.planned_date).sort();
  const period = selectedDate ? displayPlannedDate(selectedDate) : dates.length
    ? [...new Set([dates[0], dates[dates.length - 1]])].map(d => displayPlannedDate(d)).join(' – ') : 'Todas as datas';
  const individual = driverId ? remote[JSON.stringify([driverId, selectedDate || dates[0]])] : undefined;
  const unavailable = scoped.some(r => {
    const key = JSON.stringify([r.driver_id, r.planned_date]);
    return key in remote && !remote[key]?.some(s => s.number === routeNumbers.get(r.id));
  });
  const alerts = new Set<string>();
  if (!driverId) for (const r of scoped) {
    const n = routeNumbers.get(r.id);
    const s = remote[JSON.stringify([r.driver_id, r.planned_date])]?.find(entry => entry.number === n);
    if (s?.limit_cents != null && BigInt(s.invoice_cents) > BigInt(s.limit_cents)) {
      alerts.add((people?.find(p => p.id === r.driver_id)?.name ?? r.name) + ' · ' + displayPlannedDate(r.planned_date) + ' · ' + n + 'ª saída acima do limite.');
    }
  }
  const ordered = [...groups.keys()].sort((a, b) => a - b);
  const cards = [0, ...ordered.filter(n => n <= 2), ...(!driverId ? ['count' as const] : []), ...ordered.filter(n => n > 2)];
  return <section aria-label="Indicadores financeiros">
    {unavailable && <div className="notice warning" role="alert">Resumo financeiro indisponível. Os valores das NFs exibidos são locais e aguardam confirmação.
      <button className="text-btn" onClick={() => setAttempt(n => n + 1)}>Tentar novamente</button></div>}
    <div className="dashboard-stats financial-stats">
      {cards.map(n => {
        if (n === 'count') return <article key={n} className="panel dashboard-stat">
          <span className="stat-icon"><Package size={20}/></span>
          <small>Total de entregas</small><strong>{rows.length}</strong><small>Total de entregas</small>
        </article>;
        const items = n ? groups.get(n)! : rows;
        const value = invoiceCents(items);
        const cap = individual?.find(s => s.number === n)?.limit_cents;
        const limit = cap == null ? null : BigInt(cap);
        const state = limit === null ? 'Limite não configurado' : value > limit ? 'Ultrapassado' : value === limit ? 'Atingido' : 'Dentro do limite';
        const scopeKeys = new Set(scoped.filter(r => routeNumbers.get(r.id) === n).map(r => JSON.stringify([r.driver_id, r.planned_date])));
        const caps = [...scopeKeys].map(key => remote[key]?.find(entry => entry.number === n));
        const capsKnown = caps.length > 0 && caps.every(Boolean);
        const hasLimit = caps.some(entry => entry?.limit_cents != null);
        const Icon = n ? RouteIcon : Receipt;
        return <article key={n} className="panel dashboard-stat" aria-current={n && n === selectedNumber ? 'true' : undefined}>
          <span className={'stat-icon ' + (n ? 'teal-bg' : 'navy-bg')}><Icon size={20}/></span>
          <small>{n ? n + 'ª saída' : 'Total das NFs'}{driverName && ' — ' + driverName}</small>
          <strong className={n && driverId && limit !== null ? value > limit ? 'text-error' : value === limit ? 'financial-amber' : 'departure-limit-ok' : undefined}>{displayCents(value)}</strong>
          <small>{items.length} {items.length === 1 ? 'entrega' : 'entregas'}</small>
          {!n && <small>{period}</small>}
          {!!n && !driverId && <div className="overview-limit">
            <small>Saldo disponível: {capsKnown && hasLimit ? 'por motorista' : '—'}</small>
            <small>{!capsKnown ? 'Limite indisponível' : hasLimit ? 'Limite individual por motorista' : 'Limite não configurado'}</small>
          </div>}
          {!!n && driverId && <><small>Limite financeiro · {limit === null ? '—' : displayCents(limit)}</small>
            <small>Saldo disponível · {limit === null ? '—' : displayCents(limit > value ? limit-value : 0n)}</small>
            <small>{cap === undefined ? 'Limite indisponível' : state}</small>
            {limit !== null && value >= limit && <small role="status">Limite financeiro {state.toLowerCase()}.</small>}</>}
        </article>;
      })}
    </div>
    {[...alerts].map(alert => <p key={alert} className="notice warning">{alert}</p>)}
  </section>;
}
