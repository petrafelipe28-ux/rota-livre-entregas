import type { Delivery, DeliveryDeparture, DepartureOrder, Route, Status } from './types';

export const departureLabel = (number: number) => `${number}ª saída`;

export type DepartureEntry = { delivery: Delivery; route: Route };
export const departureKey = (driver: string, date: string, departure: string | null) => departure ?? `${driver}:${date}:1`;

export function routeOriginLabels(routes: Route[]) {
  const roots = new Map<string, Route>();
  for (const route of routes) {
    const origin = route.origin_route_id ?? route.id;
    if (!roots.has(origin) || origin === route.id) roots.set(origin, route);
  }
  const labels = new Map([...roots.entries()]
    .sort(([a, first], [b, second]) => first.planned_date.localeCompare(second.planned_date) || a.localeCompare(b))
    .map(([id, route], index) => [id, `ROTA ${route.origin_number ?? index + 1}`]));
  return new Map(routes.map((route) => [route.id,
    route.origin_number ? `ROTA ${route.origin_number}` : labels.get(route.origin_route_id ?? route.id) ?? route.name,
  ]));
}

export function applyDepartureOrder(entries: DepartureEntry[], saved: string[] = []) {
  const base = [...entries].sort((a, b) => {
    const range = (a.route.origin_number ?? Infinity) - (b.route.origin_number ?? Infinity);
    return range || a.route.id.localeCompare(b.route.id) || a.delivery.position - b.delivery.position;
  });
  if (!saved.length) return base;
  const routeOf = new Map(base.map(({ delivery, route }) => [delivery.id, route.id]));
  const queues = new Map<string, DepartureEntry[]>();
  for (const entry of base) {
    const queue = queues.get(entry.route.id) ?? [];
    queue.push(entry);
    queues.set(entry.route.id, queue);
  }
  const used = new Map<string, number>();
  const ordered: DepartureEntry[] = [];
  const seen = new Set<string>();
  for (const id of saved) {
    const route = routeOf.get(id);
    if (!route || seen.has(id)) continue;
    seen.add(id);
    const index = used.get(route) ?? 0;
    const entry = queues.get(route)?.[index];
    if (entry) {
      ordered.push(entry);
      used.set(route, index + 1);
    }
  }
  return [...ordered, ...[...queues.entries()].flatMap(([route, queue]) => queue.slice(used.get(route) ?? 0))];
}

export function editableDepartureDeliveries(entries: DepartureEntry[]) {
  const locked = new Set(entries.filter(({ route, delivery }) => !route.released || route.state !== 'planned'
    || delivery.status !== 'pending').map(({ route }) => route.id));
  return new Set(entries.filter(({ route }) => !locked.has(route.id)).map(({ delivery }) => delivery.id));
}

export function moveDepartureDelivery(ids: string[], id: string, target: string, editable: Set<string>) {
  if (id === target || !editable.has(id) || !editable.has(target)) return ids;
  const movable = ids.filter((item) => editable.has(item));
  const source = movable.indexOf(id), destination = movable.indexOf(target);
  if (source < 0 || destination < 0) return ids;
  movable.splice(source, 1);
  movable.splice(destination, 0, id);
  let cursor = 0;
  return ids.map((item) => editable.has(item) ? movable[cursor++] : item);
}

export function departureRouteVersions(entries: DepartureEntry[]) {
  return Object.fromEntries(entries.map(({ route }) => [route.id, route.version]));
}

export function buildDepartureGroups(routes: Route[], deliveries: Delivery[], departures: DeliveryDeparture[], driverId?: string, orders: DepartureOrder[] = [], visibleToDriver?: ReadonlySet<string>) {
  const plans = new Map(departures.map((departure) => [departure.id, departure]));
  const saved = new Map(orders.map((order) => [departureKey(driverId ?? '', order.planned_date, order.departure_id), order]));
  const byRoute = new Map<string, { route: Route; group: DepartureGroup }>();
  const byGroup = new Map<string, DepartureGroup>();

  for (const route of routes) {
    if (driverId && route.driver_id !== driverId) continue;
    const plan = route.departure_id ? plans.get(route.departure_id) ?? null : null;
    if (route.departure_id && !plan) continue;
    const key = departureKey(route.driver_id, route.planned_date, plan?.id ?? null);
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
  return [...byGroup.values()].filter((group) => group.entries.length).map((group) => {
    const order = saved.get(group.key);
    const ids = order?.delivery_ids.filter((id) => !visibleToDriver || visibleToDriver.has(id));
    const entries = ids?.length && visibleToDriver
      ? [...applyDepartureOrder(group.entries.filter(({ delivery }) => visibleToDriver.has(delivery.id)), ids),
        ...applyDepartureOrder(group.entries.filter(({ delivery }) => !visibleToDriver.has(delivery.id)))]
      : applyDepartureOrder(group.entries, ids);
    return { ...group, entries, sequenceSource: ids?.length ? order?.source : undefined };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number || a.driverId.localeCompare(b.driverId));
}

export type DepartureGroup = {
  key: string;
  plan: DeliveryDeparture | null;
  driverId: string;
  date: string;
  number: number;
  future: boolean;
  entries: DepartureEntry[];
  sequenceSource?: DepartureOrder['source'];
};

export function departureMapItems(group: DepartureGroup) {
  return group.entries.flatMap(({ delivery, route }, index) => route.released ? [{ ...delivery, position: index + 1 }] : []);
}

const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR').trim();

export function matchesDelivery(entry: DepartureGroup['entries'][number], query: string, status: Status | '', date: string) {
  const { delivery, route } = entry;
  if ((status && delivery.status !== status) || (date && (delivery.scheduled_date || route.planned_date) !== date)) return false;
  const term = normalize(query);
  if (!term) return true;
  return [delivery.customer, delivery.order_number, delivery.invoice_number].some((value) => normalize(value).includes(term)) ||
    (/^[\d\s-]+$/.test(term) && /\d/.test(term) && delivery.postal_code.includes(term.replace(/\D/g, '')));
}
