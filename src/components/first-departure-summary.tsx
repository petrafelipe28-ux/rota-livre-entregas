'use client';

import { useEffect, useMemo, useState } from 'react';
import { displayPlannedDate } from '@/lib/delivery-display';
import { displayCents } from '@/lib/driver-operation';
import { summarizeDepartures, type DepartureFinancialSummary } from '@/lib/first-departure-summary';
import { rpc } from '@/lib/supabase';
import type { Delivery, DeliveryDeparture, Route } from '@/lib/types';

export default function DriverDepartureSummary({ routes, deliveries, departures, driverId, selectedDate, showHeading = true, knownLimit }: {
  routes: Route[]; deliveries: Delivery[]; departures: DeliveryDeparture[]; driverId: string;
  selectedDate?: string; showHeading?: boolean; knownLimit?: number | null;
}) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' }).format(new Date());
  const dates = routes.filter((route) => route.driver_id === driverId).map((route) => route.planned_date).sort();
  const date = selectedDate || dates.find((value) => value >= today) || dates.at(-1) || today;
  const fallback = useMemo(() => summarizeDepartures(routes, deliveries, departures, driverId, date, knownLimit),
    [routes, deliveries, departures, driverId, date, knownLimit]);
  const [loaded, setLoaded] = useState<{ date: string; driverId: string; limit?: number | null; value: DepartureFinancialSummary[] }>();
  useEffect(() => {
    let active = true;
    void rpc('get_departure_financial_summaries', { p_driver: driverId, p_date: date }).then((value) => {
      if (active && Array.isArray(value)) setLoaded({ date, driverId, limit: knownLimit, value });
    }).catch(() => {});
    return () => { active = false; };
  }, [date, driverId, knownLimit, fallback]);
  const summaries = loaded?.date === date && loaded.driverId === driverId && loaded.limit === knownLimit ? loaded.value : fallback;
  return <section className="driver-departure-summary" aria-label="Resumo das saídas">
    {showHeading && <div className="page-heading"><div><h1>Minhas entregas</h1><p>Segue as rotas</p></div></div>}
    <p className="muted">Resumo de {displayPlannedDate(date)}</p>
    <div className="departure-summary-stats">
      {summaries.map((summary) => {
        const total = BigInt(summary.invoice_cents);
        const limit = summary.limit_cents === null ? null : BigInt(summary.limit_cents);
        const remaining = limit === null ? null : limit > total ? limit - total : 0n;
        const situation = limit === null ? 'Limite não configurado' : total > limit ? 'Ultrapassado'
          : total === limit ? 'Atingido' : 'Dentro do limite';
        return <article key={summary.number} className="panel departure-financial-card">
          <h3>{summary.number}ª saída</h3>
          <dl>
            <div><dt>Valor total das NFs</dt><dd className={limit === null ? undefined : total > limit ? 'text-error' : 'departure-limit-ok'}>{displayCents(total)}</dd></div>
            <div><dt>Total de entregas</dt><dd>{summary.delivery_count}</dd></div>
            <div><dt>Limite financeiro</dt><dd>{limit === null ? 'Não configurado' : displayCents(limit)}</dd></div>
            <div><dt>Saldo disponível</dt><dd>{remaining === null ? '—' : displayCents(remaining)}</dd></div>
            <div><dt>Situação</dt><dd>{situation}</dd></div>
          </dl>
          {limit !== null && total >= limit && <p className="notice warning" role="status">
            Novas inclusões que excedam o limite serão encaminhadas à próxima saída elegível.
          </p>}
          {summary.redirected_count > 0 && <p className="notice info">
            {summary.redirected_count} {summary.redirected_count === 1 ? 'entrega direcionada' : 'entregas direcionadas'} para esta saída pelo limite financeiro.
          </p>}
        </article>;
      })}
    </div>
  </section>;
}
