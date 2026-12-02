// The UI/demo helper mirrors the database calendar. In production the
// PostgreSQL function private.next_driver_workday is authoritative.
export type WorkdayException = {
  date: string;
  working: boolean;
  kind?: 'off' | 'holiday' | 'working';
  reason: string;
};
export type DriverWorkCalendar = {
  version?: number; // 0 means no saved calendar; manager edits use optimistic revision.
  weekdays: number[]; // ISO: Monday=1 ... Sunday=7.
  exceptions: WorkdayException[];
};

export function nextDriverWorkday(
  after: string,
  calendar: DriverWorkCalendar | null,
): string | null {
  if (!calendar?.weekdays?.length || !/^\d{4}-\d{2}-\d{2}$/.test(after)) return null;
  const [year, month, day] = after.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 1, day));
  if (start.toISOString().slice(0, 10) !== after) return null;
  for (let offset = 1; offset <= 366; offset++) {
    const date = new Date(start.getTime() + offset * 86400000);
    const iso = date.toISOString().slice(0, 10);
    const exception = calendar.exceptions.find((entry) => entry.date === iso);
    if (exception) {
      if (exception.working) return iso;
      continue;
    }
    const isoWeekday = (date.getUTCDay() + 6) % 7 + 1;
    if (calendar.weekdays.includes(isoWeekday)) return iso;
  }
  return null;
}
