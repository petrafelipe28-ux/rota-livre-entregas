import type { RawRow } from './imports';

/** Modelo de pedidos B.D: DATA DE CAPTAÇÃO não é data de entrega. */
export const bdHeaders = ['PEDIDO', 'NOME', 'VALOR', 'CEP', 'ROTA', 'DATA DE CAPTAÇÃO'] as const;

export type BdWorkbookRow = {
  line: number;
  pedido: string;
  nome: string;
  valor: number | null;
  cep: string;
  endereco_original: string;
  rota: string;
  data_captacao: string;
  issues: string[];
};

function canonical(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}

function headerKeys(raw: RawRow) {
  const names = Object.keys(raw);
  return Object.fromEntries(bdHeaders.map(header => [
    header, names.find(name => canonical(name) === canonical(header)),
  ])) as Record<(typeof bdHeaders)[number], string | undefined>;
}

export function isBdWorkbook(raw: RawRow[]) {
  return raw.length > 0 && Object.values(headerKeys(raw[0])).every(Boolean);
}

function parseAmount(value: string): number | null {
  if (!value.trim()) return null;
  const text = value.trim().replace(/^R\$\s*/, '').replace(/\s/g, '');
  let decimal = text;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(text)) {
    decimal = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+(?:,\d{1,2})?$/.test(text)) {
    decimal = text.replace(',', '.');
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(decimal)) return null;
  const amount = Number(decimal);
  return Number.isFinite(amount) && amount <= 9999999999999.99 ? amount : null;
}

/** Não supõe que o restante do CEP contenha endereço verificado ou bairro. */
export function parseBdWorkbook(raw: RawRow[]): BdWorkbookRow[] {
  if (!isBdWorkbook(raw)) {
    throw new Error('Esta planilha precisa das colunas PEDIDO, NOME, VALOR, CEP, ROTA e DATA DE CAPTAÇÃO.');
  }
  if (raw.length > 1000) throw new Error('Limite de 1.000 pedidos por planilha.');
  const keys = headerKeys(raw[0]);
  const seen = new Set<string>();
  return raw.map((source, index) => {
    const get = (header: (typeof bdHeaders)[number]) => String(source[keys[header]!] ?? '').trim();
    const pedido = get('PEDIDO');
    const nome = get('NOME');
    const rawAmount = get('VALOR');
    const valor = parseAmount(rawAmount);
    const rawCep = get('CEP');
    const prefix = /^(\d{5}-?\d{3})([\s\S]*)$/.exec(rawCep);
    const cep = prefix ? prefix[1].replace('-', '') : '';
    const endereco_original = prefix ? prefix[2].trim() : rawCep;
    const rota = get('ROTA');
    const data_captacao = get('DATA DE CAPTAÇÃO');
    const issues: string[] = [];
    if (!pedido) issues.push('Pedido ausente');
    else if (seen.has(pedido)) issues.push('Pedido repetido na planilha');
    if (pedido) seen.add(pedido);
    if (!nome) issues.push('Nome ausente');
    if (rawAmount && valor === null) issues.push('Valor não reconhecido');
    if (!cep || cep === '00000000') issues.push('CEP inválido; revisar');
    if (!rota) issues.push('Rota ausente');
    if (data_captacao && !/^(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(data_captacao)) {
      issues.push('Data de captação não reconhecida');
    }
    return { line: index + 2, pedido, nome, valor, cep, endereco_original,
      rota, data_captacao, issues };
  });
}
