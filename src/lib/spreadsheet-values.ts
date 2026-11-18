export function spreadsheetValues(row: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
        ? value
        : null,
    ]),
  );
}
