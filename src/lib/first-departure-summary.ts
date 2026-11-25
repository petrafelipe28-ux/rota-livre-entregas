import { moneyCents } from './driver-operation';
import type { Delivery, DeliveryDeparture, Event, Route } from './types';

export type DepartureFinancialSummary = {
  number: number;
  invoice_cents: string;
  limit_cents: string | null;
  delivery_count: number;
  redirected_count: number;
};

export function confirmedSummaries(value: unknown): DepartureFinancialSummary[] | null {
  if (!Array.isArray(value) || !value.length) return null;
  const valid = value.every(row => row && Number.isInteger(row.number) && row.number >= 1
    && typeof row.invoice_cents === 'string' && /^\d+$/.test(row.invoice_cents)
    && (row.limit_cents === null || (typeof row.limit_cents === 'string' && /^\d+$/.test(row.limit_cents)))
    && Number.isSafeInteger(row.delivery_count) && row.delivery_count >= 0
    && Number.isSafeInteger(row.redirected_count) && row.redirected_count >= 0);
  return valid ? value : null;
}
type InvoiceDelivery = Pick<Delivery, 'id' | 'invoice_amount' | 'nfe_key'>;

export function invoiceCents(deliveries: InvoiceDelivery[]) {
  const invoices = new Map<string, bigint>();
  for (const delivery of deliveries) {
    const amount = moneyCents(delivery.invoice_amount);
    if (amount === null) continue;
    const key = delivery.nfe_key.trim();
    const reference = /^\d{44}$/.test(key) ? key : delivery.id;
    if (amount > (invoices.get(reference) ?? -1n)) invoices.set(reference, amount);
  }
  return [...invoices.values()].reduce((total, amount) => total + amount, 0n);
}

export function summarizeDepartures(routes: Route[], deliveries: Delivery[], waves: DeliveryDeparture[],
  driverId: string, date: string, limit: number | null = null, events: Event[] = []): DepartureFinancialSummary[] {
  const driverWaves = waves.filter((wave) => wave.driver_id === driverId && wave.planned_date === date);
  const departureNumbers = new Map(driverWaves.map((wave) => [wave.id, wave.number]));
  const byRoute = new Map(routes.filter((route) => route.driver_id === driverId && route.planned_date === date)
    .map((route) => [route.id, route.departure_id ? departureNumbers.get(route.departure_id) : 1]));
  return [1, ...[...departureNumbers.values()].sort((a, b) => a - b)].map((number) => {
    const rows = deliveries.filter((delivery) => byRoute.get(delivery.route_id) === number);
    return {
      number, invoice_cents: invoiceCents(rows).toString(), limit_cents: limit === null ? null : String(limit),
      delivery_count: rows.length,
      redirected_count: events.filter((event) => event.kind === 'departure_limit_redirected' && byRoute.get(event.route_id) === number).length,
    };
  });
}
