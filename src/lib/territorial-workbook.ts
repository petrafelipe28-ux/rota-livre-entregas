import type { Workbook } from 'exceljs';
import { readRouteWorkbook, type RouteWorkbookRow } from './cep-driver-import';

export type TerritorialDriver = { key: string; name: string; originalNames: string[] };
export type TerritorialRoute = {
  number: string;
  code: string;
  drivers: { driverKey: string; priority: number }[];
};
export type TerritorialWorkbook = {
  drivers: TerritorialDriver[];
  routes: TerritorialRoute[];
  ceps: RouteWorkbookRow[];
  issues: { sheet: string; line: number; message: string }[];
};

export function normalizeOperationalName(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim().toLocaleLowerCase('pt-BR');
}

function routeNumber(value: string): string | null {
  const valueTrimmed = value.trim();
  if (!/^\d+$/.test(valueTrimmed)) return null;
  const number = valueTrimmed.replace(/^0+/, '') || '0';
  return number === '0' || number.length > 9 ? null : number;
}

/** Parse a territorial snapshot without creating Auth accounts or assignments. */
export function readTerritorialWorkbook(workbook: Workbook): TerritorialWorkbook {
  const ceps = readRouteWorkbook(workbook);
  if (!ceps) throw new Error('A planilha deve conter as abas ROTA e MOTORISTAS com os cabeçalhos esperados.');
  const sheet = workbook.worksheets.find(item => normalizeOperationalName(item.name) === 'motoristas')!;
  const drivers = new Map<string, TerritorialDriver>();
  const routes = new Map<string, TerritorialRoute>();
  const issues: TerritorialWorkbook['issues'] = [];
  const getRoute = (number: string) => {
    let route = routes.get(number);
    if (!route) {
      route = { number, code: `RT-${number.padStart(3, '0')}`, drivers: [] };
      routes.set(number, route);
    }
    return route;
  };
  sheet.eachRow((row, line) => {
    if (line === 1) return;
    const label = row.getCell(1).text.trim();
    const names = [row.getCell(2).text, row.getCell(3).text];
    if (!label && names.every(name => !name.trim())) return;
    const number = routeNumber(label);
    if (!number) {
      issues.push({ sheet: sheet.name, line, message: 'Número de rota inválido; requer revisão.' });
      return;
    }
    const route = getRoute(number);
    names.forEach((original, index) => {
      const name = original.trim().replace(/\s+/g, ' ');
      if (!name) return;
      const key = normalizeOperationalName(name);
      let driver = drivers.get(key);
      if (!driver) { driver = { key, name, originalNames: [] }; drivers.set(key, driver); }
      if (!driver.originalNames.includes(name)) driver.originalNames.push(name);
      const existing = route.drivers.find(item => item.driverKey === key);
      if (existing) existing.priority = Math.min(existing.priority, index + 1);
      else route.drivers.push({ driverKey: key, priority: index + 1 });
    });
  });
  for (const cep of ceps) for (const label of cep.routes) {
    const number = routeNumber(label);
    if (number) getRoute(number);
    else if (normalizeOperationalName(label) !== 'risco')
      issues.push({ sheet: 'ROTA', line: cep.lines[0], message: `Rota ${label} inválida; requer revisão.` });
  }
  for (const route of routes.values()) route.drivers.sort((a,b) => a.priority - b.priority || a.driverKey.localeCompare(b.driverKey));
  return { drivers: [...drivers.values()], routes: [...routes.values()].sort((a,b) => Number(a.number)-Number(b.number)), ceps, issues };
}
