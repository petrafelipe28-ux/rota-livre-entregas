import type { DepartureEntry, DepartureGroup } from './delivery-departures';

/** Preserves the saved order within each departure. Earlier departures require explicit selection. */
export function remainingThirdDeparture(
  groups: readonly DepartureGroup[], driverId: string, date: string,
  includeEarlierIds: readonly string[] = [],
): DepartureEntry[] {
  const earlier = new Set(includeEarlierIds);
  if (earlier.size !== includeEarlierIds.length) throw new Error('Entrega selecionada mais de uma vez.');
  const scoped = groups.filter(group => group.driverId === driverId && group.date === date && group.number <= 3)
    .slice().sort((a, b) => a.number - b.number);
  const availableEarlier = new Set(scoped.filter(group => group.number < 3)
    .flatMap(group => group.entries.filter(({ delivery }) => delivery.status === 'pending').map(({ delivery }) => delivery.id)));
  if (includeEarlierIds.some(id => !availableEarlier.has(id))) throw new Error('Entrega anterior não está disponível.');
  const result = scoped.flatMap(group => group.entries.filter(({ delivery }) => delivery.status === 'pending' &&
    (group.number === 3 || earlier.has(delivery.id))));
  if (new Set(result.map(({ delivery }) => delivery.id)).size !== result.length) throw new Error('Entrega duplicada na sequência.');
  return result;
}
