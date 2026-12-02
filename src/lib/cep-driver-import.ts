import type { Profile } from './types';
import type { RawRow } from './imports';

export type CepDriverMapping = { cep: string; driver: string };
export type CepDriverReview = {
  line: number;
  cep: string;
  driverInput: string;
  driverId: string | null;
  driverName: string;
  errors: string[];
};

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLocaleLowerCase('pt-BR');
}

function headerKey(value: string) {
  return normalize(value).replace(/[^a-z0-9]/g, '');
}

export function suggestCepDriverMapping(headers: string[]): CepDriverMapping {
  const match = (aliases: string[]) =>
    headers.find((header) => aliases.includes(headerKey(header))) ?? '';
  return {
    cep: match(['cep', 'cepentrega', 'codigopostal', 'postalcode']),
    driver: match(['motorista', 'nomedomotorista', 'motoristanome', 'driver', 'drivername']),
  };
}

export function reviewCepDriverRows(
  rows: RawRow[],
  mapping: CepDriverMapping,
  drivers: Pick<Profile, 'id' | 'name' | 'role' | 'active'>[],
): CepDriverReview[] {
  if (rows.length > 1000) throw new Error('O limite é de 1.000 linhas por planilha.');
  const byName = new Map<string, typeof drivers>();
  for (const driver of drivers.filter((item) => item.role === 'driver' && item.active)) {
    const key = normalize(driver.name);
    byName.set(key, [...(byName.get(key) ?? []), driver]);
  }
  return rows.map((source, index) => {
    const rawCep = mapping.cep ? String(source[mapping.cep] ?? '').trim() : '';
    const cep = rawCep.replace(/[.\s-]/g, '');
    const driverInput = mapping.driver ? String(source[mapping.driver] ?? '').trim() : '';
    const matches = byName.get(normalize(driverInput)) ?? [];
    const errors: string[] = [];
    if (!mapping.cep || !mapping.driver) errors.push('Associe as colunas CEP e Motorista.');
    if (!/^\d{8}$/.test(cep)) {
      errors.push('CEP precisa ter 8 dígitos. Preserve zeros à esquerda na planilha.');
    }
    if (!driverInput) errors.push('Informe o nome do motorista.');
    else if (!matches.length) errors.push('Motorista não encontrado entre os motoristas ativos.');
    else if (matches.length > 1) errors.push('Existem motoristas ativos com o mesmo nome; identifique-os antes de importar.');
    return {
      line: index + 2,
      cep,
      driverInput,
      driverId: matches.length === 1 ? matches[0].id : null,
      driverName: matches.length === 1 ? matches[0].name : driverInput,
      errors,
    };
  });
}

function csvCell(value: string) {
  // Excel interprets leading =,+,-,@ as formulas: neutralize for exported CSV.
  const safe = /^[=+\-@]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function cepDriverCsv(rows: CepDriverReview[]) {
  if (!rows.length || rows.some((row) => row.errors.length || !row.driverId)) {
    throw new Error('Corrija os CEPs e os motoristas antes de exportar a conferência.');
  }
  return '\uFEFFCEP;Motorista\n' +
    rows.map((row) => [csvCell(row.cep), csvCell(row.driverName)].join(';')).join('\n') + '\n';
}

export const cepDriverTemplateCsv = '\uFEFFCEP;Motorista\n';
