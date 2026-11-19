import Papa from 'papaparse';
import { spreadsheetValues } from './spreadsheet-values';
import { statusLabel, type Delivery, type Profile, type Route, type Status } from './types';

const columns = [
  ['driver', 'Motorista', 26], ['route', 'Rota', 26], ['region', 'Região', 25],
  ['planned_date', 'Data da rota', 16], ['position', 'Ordem', 10],
  ['delivery_reference', 'Referência da entrega', 24], ['order_number', 'Pedido', 18],
  ['invoice_number', 'Nota fiscal', 18], ['invoice_series', 'Série', 10], ['nfe_key', 'Chave NF-e', 48],
  ['customer', 'Cliente', 28], ['address', 'Endereço completo', 48], ['district', 'Bairro', 24],
  ['city', 'Cidade', 22], ['state', 'UF', 8], ['postal_code', 'CEP', 14],
  ['invoice_amount', 'Valor da NF', 18], ['order_amount', 'Valor do pedido', 18],
  ['volumes', 'Volumes', 12], ['weight', 'Peso', 12], ['phone', 'Telefone', 18],
  ['status', 'Status', 18], ['scheduled_date', 'Data prevista', 16], ['notes', 'Observações', 50],
  ['updated_at', 'Atualizado (Brasília)', 24],
] as const;
const identifiers = new Set<string>(['postal_code', 'nfe_key', 'order_number', 'invoice_number', 'invoice_series', 'delivery_reference', 'phone']);
const unsafeText = /^(?:[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]*[=+\-@＝＋－＠]|['\t\r\n])/u;
const protectedText = (key: string, value: string) => unsafeText.test(value) ||
  (identifiers.has(key) && /^\d+$/.test(value) && (value.startsWith('0') || value.length > 15));

export type ExportRow = ReturnType<typeof exportRows>[number];
export type ExportFilters = {
  driver?: string; route?: string; region?: string; date?: string;
  status?: Status | ''; from?: string; to?: string;
};

export function exportRows(deliveries: Delivery[], routes: Route[], drivers: Profile[], filters: ExportFilters = {}) {
  const byRoute = new Map(routes.map((route) => [route.id, route]));
  const byDriver = new Map(drivers.map((driver) => [driver.id, driver.name]));
  return deliveries.flatMap((delivery) => {
    const route = byRoute.get(delivery.route_id);
    if (!route) return [];
    const day = delivery.scheduled_date || route.planned_date;
    const region = delivery.coverage_region ?? route.region;
    if (
      (filters.driver && route.driver_id !== filters.driver) ||
      (filters.route && route.id !== filters.route) ||
      (filters.region && region !== filters.region) ||
      (filters.date && route.planned_date !== filters.date) ||
      (filters.status && delivery.status !== filters.status) ||
      (filters.from && (!day || day < filters.from)) ||
      (filters.to && (!day || day > filters.to))
    ) return [];
    return [{
      ...delivery, driver: byDriver.get(route.driver_id) ?? '', route: route.name,
      region, planned_date: route.planned_date, status: statusLabel[delivery.status],
      updated_at: new Date(delivery.updated_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    }];
  });
}

export function exportCsv(rows: ExportRow[]) {
  return '\ufeff' + Papa.unparse({
    fields: columns.map(([, label]) => label),
    data: rows.map((row) => columns.map(([key]) => {
      const value = row[key];
      if (typeof value === 'number' && (key === 'invoice_amount' || key === 'order_amount'))
        return value.toFixed(2).replace('.', ',');
      if (typeof value === 'number') return String(value).replace('.', ',');
      if (typeof value !== 'string') return '';
      return protectedText(key, value) ? "'" + value : value;
    })),
  }, { delimiter: ';', newline: '\r\n', quotes: true });
}

// O apóstrofo de transporte só é retirado no formato emitido por este sistema.
export function restoreExportedCsv(rows: Record<string, string>[], headers: string[]) {
  if (headers.length !== columns.length || columns.some(([, label], i) => headers[i] !== label)) return rows;
  return rows.map((row) => Object.fromEntries(columns.map(([key, label]) => {
    const value = row[label] ?? '';
    return [label, value.startsWith("'") && protectedText(key, value.slice(1)) ? value.slice(1) : value];
  })));
}

export async function exportXlsx(rows: ExportRow[]) {
  const { default: Excel } = await import('exceljs');
  const book = new Excel.Workbook();
  book.creator = 'Rota Livre';
  const sheet = book.addWorksheet('Entregas');
  sheet.columns = columns.map(([key, header, width]) => ({
    key, header, width,
    ...((key === 'invoice_amount' || key === 'order_amount') ? { style: { numFmt: '"R$" #,##0.00' } } : {}),
  }));
  for (const row of rows) sheet.addRow(spreadsheetValues(row));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF532032' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return book.xlsx.writeBuffer();
}

export function downloadDeliveryFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadDeliveries(rows: ExportRow[], format: 'xlsx' | 'csv', demo: boolean) {
  const contents = format === 'xlsx' ? await exportXlsx(rows) : exportCsv(rows);
  const type = format === 'xlsx'
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'text/csv;charset=utf-8';
  downloadDeliveryFile(new Blob([contents], { type }), `rota-livre-${demo ? 'DEMONSTRACAO' : 'entregas'}.${format}`);
}
