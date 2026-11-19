const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const date = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone: 'UTC' });

export function displayBrl(amount: number | null | undefined) {
  return amount == null || !Number.isFinite(amount) ? 'Valor não informado' : brl.format(amount);
}

export function displayPlannedDate(value: string) {
  const day = new Date(value + 'T12:00:00Z');
  return Number.isNaN(day.getTime()) ? null : date.format(day);
}

export function displayCep(value: string) {
  const match = /^(\d{5})-?(\d{3})$/.exec(value.trim());
  return match ? `CEP ${match[1]}-${match[2]}` : 'CEP não informado';
}
