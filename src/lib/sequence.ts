import type { Delivery } from './types';
export function reorder(
  items: Delivery[],
  id: string,
  target: number,
): Delivery[] {
  const movable = items.filter((x) => x.status !== 'delivered');
  const item = movable.find((x) => x.id === id);
  if (!item) return items;
  const slots = items
    .map((x, i) => (x.status !== 'delivered' ? i : -1))
    .filter((i) => i >= 0);
  const targetMovable = slots.indexOf(target);
  if (targetMovable < 0) return items;
  const rest = movable.filter((x) => x.id !== id);
  rest.splice(targetMovable, 0, item);
  let index = 0;
  return items.map((x, i) => ({
    ...(x.status === 'delivered' ? x : rest[index++]),
    position: i + 1,
  }));
}
export function selectSequence(
  items: Delivery[],
  chosen: string[],
): Delivery[] {
  const movable = items.filter((x) => x.status !== 'delivered');
  const ids = [...new Set(chosen)].filter((id) =>
    movable.some((x) => x.id === id),
  );
  const ordered = [
    ...ids.map((id) => movable.find((x) => x.id === id)!),
    ...movable.filter((x) => !ids.includes(x.id)),
  ];
  let i = 0;
  return items.map((x, pos) => ({
    ...(x.status === 'delivered' ? x : ordered[i++]),
    position: pos + 1,
  }));
}
export function nextDelivery(items: Delivery[]) {
  return items.find(
    (x) => x.status === 'in_progress' || x.status === 'pending',
  );
}
