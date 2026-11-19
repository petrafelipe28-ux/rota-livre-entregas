import type { Delivery, Route } from './types';

const routesPerGroup = 15;

export function driverRoutes(routes: Route[], deliveries: Delivery[], driverId: string) {
  const eligible = routes
    .filter((route) => route.released && route.driver_id === driverId)
    .sort((a, b) => a.planned_date.localeCompare(b.planned_date) || a.id.localeCompare(b.id));
  const byRoute = new Map(eligible.map((route) => [route.id, [] as Delivery[]]));
  for (const delivery of deliveries) byRoute.get(delivery.route_id)?.push(delivery);

  return eligible
    .filter((route) => byRoute.get(route.id)!.length > 0)
    .map((route, index) => ({
      route,
      deliveries: byRoute.get(route.id)!.sort((a, b) => a.position - b.position),
      label: `ROTA ${(index % routesPerGroup) + 1}`,
      group: Math.floor(index / routesPerGroup) + 1,
    }));
}

export type DriverRoute = ReturnType<typeof driverRoutes>[number];

export function samePlanningDay(source: Route, target: Route) {
  return !source.departure_id && !target.departure_id && source.state === 'planned' && target.state === 'planned' &&
    source.id !== target.id && source.driver_id === target.driver_id &&
    source.planned_date === target.planned_date;
}

export function verifiedDeliveryCoordinates(delivery: Delivery) {
  const { lat, lng } = delivery;
  return delivery.address_verified && lat != null && lng != null &&
    Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? { lat, lng }
    : null;
}

function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function suggestRoute(source: Route, stop: Delivery, routes: Route[], deliveries: Delivery[]) {
  const point = verifiedDeliveryCoordinates(stop);
  if (!point) return null;
  const candidates = routes.filter((route) => samePlanningDay(source, route));
  const distances = new Map([source, ...candidates].map((route) => [route.id, [] as number[]]));
  for (const delivery of deliveries) {
    const matches = distances.get(delivery.route_id);
    if (!matches || delivery.id === stop.id) continue;
    const neighbor = verifiedDeliveryCoordinates(delivery);
    if (neighbor) matches.push(distanceKm(point, neighbor));
  }
  const closest = candidates.flatMap((route) => {
    const nearby = distances.get(route.id)!.sort((a, b) => a - b);
    if (nearby.length < 2 || nearby[1] > 3 || nearby.at(-1)! > 8) return [];
    return [{ route, distance: (nearby[0] + nearby[1]) / 2 }];
  }).sort((a, b) => a.distance - b.distance);
  const [best, other] = closest;
  if (!best) return null;
  const current = distances.get(source.id)!.reduce((minimum, km) => Math.min(minimum, km), Infinity);
  if (best.distance + 0.5 >= current || (other && best.distance + 0.5 >= other.distance)) return null;
  return best.route;
}
