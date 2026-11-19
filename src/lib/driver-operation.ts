import { departureKey } from './delivery-departures';
import type { Delivery, DriverOperationData, Profile, Route } from './types';

type DriverOperationSnapshot = Pick<DriverOperationData, 'routes' | 'deliveries' | 'visible_delivery_ids'>;
export type DriverOperationResponse = Omit<DriverOperationData, keyof DriverOperationSnapshot> & Partial<DriverOperationSnapshot>;

export function completeDriverOperation(response: DriverOperationResponse, driverId: string, routes: Route[], deliveries: Delivery[]): DriverOperationData {
  if (response.routes && response.deliveries && response.visible_delivery_ids) {
    return { ...response, routes: response.routes, deliveries: response.deliveries, visible_delivery_ids: response.visible_delivery_ids };
  }
  const ownedRoutes = routes.filter((route) => route.driver_id === driverId);
  const ownedRouteIds = new Set(ownedRoutes.map((route) => route.id));
  const visibleRouteIds = new Set(ownedRoutes.filter((route) => route.released || route.departure_id).map((route) => route.id));
  const savedIds = new Set(response.orders.flatMap((order) => order.delivery_ids));
  const ownedDeliveries = deliveries.filter((delivery) => ownedRouteIds.has(delivery.route_id));
  return { ...response, routes: ownedRoutes, deliveries: ownedDeliveries,
    visible_delivery_ids: ownedDeliveries.filter((delivery) => visibleRouteIds.has(delivery.route_id) || savedIds.has(delivery.id))
      .map((delivery) => delivery.id) };
}

export function operationDrivers(people: Profile[], routes: Route[], deliveries: Delivery[], date: string) {
  const counts = new Map<string, number>();
  for (const delivery of deliveries) counts.set(delivery.route_id, (counts.get(delivery.route_id) ?? 0) + 1);
  const routesByDriver = new Map<string, Route[]>();
  for (const route of routes) {
    if (date && route.planned_date !== date) continue;
    const assigned = routesByDriver.get(route.driver_id) ?? [];
    assigned.push(route);
    routesByDriver.set(route.driver_id, assigned);
  }
  return people.filter((person) => person.role === 'driver' && person.active).map((person) => {
    const assigned = routesByDriver.get(person.id) ?? [];
    const departures = new Set(assigned.map((route) => departureKey(person.id, route.planned_date, route.departure_id ?? null)));
    const status: 'idle' | 'in_progress' | 'completed' | 'released' | 'held' = !assigned.length ? 'idle'
      : assigned.some((route) => route.state === 'in_progress') ? 'in_progress'
        : assigned.every((route) => route.state === 'completed') ? 'completed'
          : assigned.some((route) => route.state === 'planned' && route.released) ? 'released' : 'held';
    return { person, deliveries: assigned.reduce((total, route) => total + (counts.get(route.id) ?? 0), 0),
      departures: departures.size, status };
  }).sort((a, b) => a.person.name.localeCompare(b.person.name, 'pt-BR'));
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const maxCargoCents = 999999999999999n;

export function moneyCents(amount: number | string | null | undefined): bigint | null {
  const match = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(String(amount ?? ''));
  return match ? BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : null;
}

export function displayCents(value: bigint | number) {
  const cents = BigInt(value);
  return brl.formatToParts(cents / 100n).map((part) =>
    part.type === 'fraction' ? (cents % 100n).toString().padStart(2, '0') : part.value).join('');
}

type FiscalGroup = { rows: Delivery[]; counterpart: Set<string>; unidentified: boolean };
type FiscalIssue = { label: string; reason: string };
const invoiceKey = (delivery: Delivery) => /^\d{44}$/.test(delivery.nfe_key.trim()) ? delivery.nfe_key.trim() : '';
const orderId = (delivery: Delivery) => delivery.order_number.trim().toLocaleUpperCase('pt-BR');

function addFiscalRow(groups: Map<string, FiscalGroup>, id: string, counterpart: string, row: Delivery) {
  const group = groups.get(id) ?? { rows: [], counterpart: new Set<string>(), unidentified: false };
  group.rows.push(row);
  if (counterpart) group.counterpart.add(counterpart);
  else group.unidentified = true;
  groups.set(id, group);
}

function singleAmount(values: (number | null | undefined)[]) {
  const cents = values.filter((value) => value != null).map(moneyCents);
  const unique = new Set(cents);
  return unique.size === 1 ? cents[0] : null;
}

function conflictingFiscalField(values: string[]) {
  return new Set(values.map((value) => value.trim().replace(/^0+(?=\d)/, '')).filter(Boolean)).size > 1;
}

export function driverFinancialTotals(deliveries: Delivery[]) {
  const invoices = new Map<string, FiscalGroup>();
  const orders = new Map<string, FiscalGroup>();
  const issues: FiscalIssue[] = [];
  for (const row of deliveries) {
    const key = invoiceKey(row), order = orderId(row);
    if (key) addFiscalRow(invoices, key, order, row);
    else issues.push({ label: row.invoice_number ? `NF ${row.invoice_number}` : row.customer,
      reason: 'Chave NF-e ausente ou inválida. Número e série isolados não identificam o emitente.' });
    if (order) addFiscalRow(orders, order, key, row);
    else if (row.order_amount != null) issues.push({ label: row.customer, reason: 'Valor do pedido informado sem número de pedido.' });
  }

  const verifiedInvoices = new Map<string, bigint>();
  let invoiceTotal = 0n, differentOrderTotal = 0n, comparedOrders = 0;
  for (const [key, invoice] of invoices) {
    const amount = singleAmount(invoice.rows.map((row) => row.invoice_amount));
    if (amount === null || conflictingFiscalField(invoice.rows.map((row) => row.invoice_number)) ||
      conflictingFiscalField(invoice.rows.map((row) => row.invoice_series))) {
      issues.push({ label: `NF ${invoice.rows[0].invoice_number || key}`, reason: 'Valor, número ou série da NF ausente ou conflitante.' });
      continue;
    }
    verifiedInvoices.set(key, amount);
    invoiceTotal += amount;
  }
  for (const [id, order] of orders) {
    const [key] = order.counterpart;
    const invoice = invoices.get(key);
    const invoiceAmount = verifiedInvoices.get(key);
    const amount = singleAmount(order.rows.map((row) => row.order_amount));
    if (order.unidentified || order.counterpart.size !== 1 || invoice?.unidentified || invoice?.counterpart.size !== 1 ||
      invoiceAmount === undefined || amount === null) {
      issues.push({ label: `Pedido ${id}`, reason: 'Valor ausente ou conflitante, ou vínculo sem correspondência única com uma NF.' });
      continue;
    }
    comparedOrders++;
    if (amount !== invoiceAmount) differentOrderTotal += amount;
  }
  return { invoiceTotal, differentOrderTotal, verifiedInvoices: verifiedInvoices.size, comparedOrders, issues };
}
