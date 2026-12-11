export type TerritorialCandidate = {
  operationalId: string;
  profileId: string | null;
  activeProfile: boolean;
  priority: number;
  available: boolean | null;
  assignedStops: number;
  remainingStops: number | null;
  remainingCents: number | null;
};
export type TerritorialDecision =
  | { status: 'suggested'; operationalId: string; profileId: string }
  | { status: 'review'; reason: 'risk' | 'route_conflict' | 'no_route' | 'unknown_load' | 'no_available_driver' };

/** Suggest only; the database must revalidate availability, load and financial limits on approval. */
export function suggestTerritorialDriver(input: {
  risk: boolean;
  routeCount: number;
  deliveryCents: number | null;
  candidates: readonly TerritorialCandidate[];
}): TerritorialDecision {
  if (input.risk) return { status: 'review', reason: 'risk' };
  if (input.routeCount > 1) return { status: 'review', reason: 'route_conflict' };
  if (input.routeCount !== 1) return { status: 'review', reason: 'no_route' };
  const amount = input.deliveryCents;
  if (amount === null || !Number.isSafeInteger(amount) || amount < 0)
    return { status: 'review', reason: 'unknown_load' };
  const eligible = input.candidates.filter(candidate =>
    candidate.profileId && candidate.activeProfile && candidate.available === true &&
    (candidate.remainingStops === null || (Number.isSafeInteger(candidate.remainingStops) && candidate.remainingStops > 0)) &&
    (candidate.remainingCents === null || (Number.isSafeInteger(candidate.remainingCents) && candidate.remainingCents >= amount)) &&
    Number.isSafeInteger(candidate.assignedStops) && candidate.assignedStops >= 0 &&
    Number.isSafeInteger(candidate.priority) && candidate.priority > 0,
  ).sort((a,b) => a.assignedStops - b.assignedStops || a.priority - b.priority || a.operationalId.localeCompare(b.operationalId));
  if (!eligible.length) return { status: 'review', reason: 'no_available_driver' };
  return { status: 'suggested', operationalId: eligible[0].operationalId, profileId: eligible[0].profileId! };
}
