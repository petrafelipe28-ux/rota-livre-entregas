import type { Delivery, DeliveryDeparture, Route, Status } from './types';

export const departureLabel = (number: number) => `${number}ª saída`;

export function buildDepartureGroups(routes: Route[], deliveries: Delivery[], departures: DeliveryDeparture[], driverId?: string) {
  const plans = new Map(departures.map((departure) => [departure.id, departure]));
  const byRoute = new Map<string, { route: Route; group: DepartureGroup }>();
  const byGroup = new Map<string, DepartureGroup>();

  for (const route of routes) {
    if (driverId && route.driver_id !== driverId) continue;
    const plan = route.departure_id ? plans.get(route.departure_id) ?? null : null;
    if (route.departure_id && !plan) continue;
    const key = plan?.id ?? `${route.driver_id}:${route.planned_date}:1`;
    let group = byGroup.get(key);
    if (!group) {
      group = { key, plan, driverId: route.driver_id, date: route.planned_date, number: plan?.number ?? 1, future: !!plan, entries: [] };
      byGroup.set(key, group);
    }
    if (route.state !== 'planned') group.future = false;
    byRoute.set(route.id, { route, group });
  }
  for (const delivery of deliveries) {
    const entry = byRoute.get(delivery.route_id);
    if (entry) entry.group.entries.push({ delivery, route: entry.route });
  }
  return [...byGroup.values()].filter((group) => group.entries.length).map((group) => ({
    ...group,
    entries: group.entries.sort((a, b) => a.route.name.localeCompare(b.route.name, 'pt-BR')
      || a.route.id.localeCompare(b.route.id) || a.delivery.position - b.delivery.position),
  })).sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number || a.driverId.localeCompare(b.driverId));
}

type DepartureGroup = {
  key: string;
  plan: DeliveryDeparture | null;
  driverId: string;
  date: string;
  number: number;
  future: boolean;
  entries: { delivery: Delivery; route: Route }[];
};

const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim();

export function matchesDelivery(entry: DepartureGroup['entries'][number], query: string, status: Status | '', date: string) {
  const { delivery, route } = entry;
  if ((status && delivery.status !== status) || (date && (delivery.scheduled_date || route.planned_date) !== date)) return false;
  const term = normalize(query);
  if (!term) return true;
  return [delivery.customer, delivery.order_number, delivery.invoice_number].some((value) => normalize(value).includes(term)) ||
    (/^[\d\s-]+$/.test(term) && /\d/.test(term) && delivery.postal_code.includes(term.replace(/\D/g, '')));
}
