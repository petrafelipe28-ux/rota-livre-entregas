/** Dia seguinte à data da operação, sem aplicar agenda ou fuso do navegador. */
export function nextCalendarDay(source: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source)) throw new Error('Data da rota inválida.');
  const date = new Date(`${source}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== source)
    throw new Error('Data da rota inválida.');
  date.setUTCDate(date.getUTCDate() + 1);
  const next = date.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new Error('Data da rota fora do intervalo permitido.');
  return next;
}
