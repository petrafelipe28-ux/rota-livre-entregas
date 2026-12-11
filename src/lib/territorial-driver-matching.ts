import { normalizeOperationalName, type TerritorialWorkbook } from './territorial-workbook';

export type DriverNameResolution = {
  input_name: string;
  profile_id: string | null;
  driver_code: string | null;
  status: 'matched' | 'linked' | 'missing' | 'inactive' | 'ambiguous';
};

/** Produces one review item per unresolved name, regardless of CEP count. */
export function consolidateTerritorialDriverReview(
  workbook: TerritorialWorkbook,
  resolutions: readonly DriverNameResolution[],
) {
  const resolved = new Map(resolutions.map(result => [normalizeOperationalName(result.input_name),result]));
  return workbook.drivers.flatMap(driver => {
    const result = resolved.get(driver.key);
    if (result && (result.status === 'linked' || result.status === 'matched') && result.profile_id && result.driver_code) return [];
    const routes = workbook.routes.filter(route => route.drivers.some(item => item.driverKey === driver.key)).map(route => route.code);
    return [{ name: driver.name, originalNames: driver.originalNames, routes,
      reason: result?.status === 'inactive' || result?.status === 'ambiguous' ? result.status : 'missing' as const }];
  });
}

/** CEPs keep a territorial route reference; a single name binding updates the route's candidates. */
export function projectTerritorialRoutes(workbook: TerritorialWorkbook, resolutions: readonly DriverNameResolution[]) {
  const byName = new Map(resolutions.map(result => [normalizeOperationalName(result.input_name),result]));
  return workbook.routes.map(route => ({
    code: route.code,
    number: route.number,
    drivers: route.drivers.flatMap(driver => {
      const match=byName.get(driver.driverKey);
      return match && (match.status==='matched' || match.status==='linked') && match.profile_id && match.driver_code
        ? [{ profileId:match.profile_id, code:match.driver_code, priority:driver.priority }] : [];
    }),
  }));
}
