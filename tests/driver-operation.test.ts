import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDepartureGroups } from '../src/lib/delivery-departures';
import { confirmedSummaries, invoiceCents } from '../src/lib/first-departure-summary';
import { displayCep } from '../src/lib/delivery-display';
import { completeDriverOperation, displayCents, driverFinancialTotals, moneyCents, operationDrivers } from '../src/lib/driver-operation';
import { DEMO_MANAGER, DemoStore, seedDemo } from '../src/lib/demo';
import type { Delivery, DriverOperationData } from '../src/lib/types';

const ana = 'demo-driver-ana';
const bruno = 'demo-driver-bruno';
const data = seedDemo();
function row(order: string, invoice: number, invoiceAmount: number | null, orderAmount: number | null, patch: Partial<Delivery> = {}) {
  return { ...data.deliveries[0], order_number: order, invoice_number: String(invoice), invoice_series: '1',
    nfe_key: String(invoice).padStart(44, '1'), invoice_amount: invoiceAmount, order_amount: orderAmount, ...patch };
}

test('o painel aceita a resposta inicial da migration 009 e mantém o escopo do motorista', () => {
  const day = data.routes[0].planned_date;
  const heldRoutes = data.routes.map((route) => route.id === data.routes[0].id ? { ...route, released: false } : route);
  const saved = data.deliveries[0];
  const metadata = { departures: [], limit_cents: 20000, limit_version: 1, orders: [
    { planned_date: day, departure_id: null, delivery_ids: [saved.id], source: 'manual' as const },
  ] };
  const operation = completeDriverOperation(metadata, ana, heldRoutes, data.deliveries);
  assert.equal(operation.deliveries.length, 10);
  assert.ok(operation.routes.every((route) => route.driver_id === ana));
  assert.ok(operation.visible_delivery_ids.includes(saved.id));
  assert.equal(operation.visible_delivery_ids.includes(data.deliveries[1].id), false);
  const [group] = buildDepartureGroups(operation.routes, operation.deliveries, operation.departures, ana, operation.orders, new Set(operation.visible_delivery_ids));
  assert.equal(group.entries[0].delivery.id, saved.id);
  assert.equal(group.sequenceSource, 'manual');
  assert.equal(operation.limit_cents, 20000);
});

test('o painel contém um cartão por motorista ativo e conta saídas distintas, inclusive as sem entregas', () => {
  const date = data.routes[0].planned_date;
  const routes = [...data.routes, { ...data.routes[0], id: 'extra', departure_id: 'segunda', origin_route_id: data.routes[0].id }];
  const people = [...data.profiles, { id: 'inactive', name: 'Inativo', active: false, role: 'driver' as const },
    { id: 'new', name: 'Sem rota', active: true, role: 'driver' as const }];
  const summaries = operationDrivers(people, routes, data.deliveries, date);
  assert.equal(summaries.length, 3);
  const [first, second, idle] = summaries;
  assert.deepEqual([first.person.id, first.deliveries, first.departures, first.status], [ana, 10, 2, 'released']);
  assert.deepEqual([second.person.id, second.deliveries, second.departures, second.status], [bruno, 3, 1, 'in_progress']);
  assert.deepEqual([idle.deliveries, idle.departures, idle.status], [0, 0, 'idle']);
  const retidas = routes.filter((route) => route.driver_id === ana).map((route) => ({ ...route, released: false }));
  assert.equal(operationDrivers(people, retidas, data.deliveries, date)[0].status, 'held');
  assert.equal(operationDrivers(people, retidas.map((route) => ({ ...route, state: 'completed' })), data.deliveries, date)[0].status, 'completed');
});

test('valores deduplicam NF e pedido desdobrado e comparam exatamente em centavos', () => {
  const same = row('A', 101, 1000, 1000), lower = row('B', 102, 2000, 1700), alsoLower = row('C', 103, 3000, 2800);
  const exact = row('D', 104, 0.3, 0.3);
  const result = driverFinancialTotals([same, lower, { ...lower, id: 'split', invoice_amount: null }, alsoLower, exact]);
  assert.equal(result.invoiceTotal, 600030n);
  assert.equal(result.differentOrderTotal, 450000n);
  assert.equal(result.comparedOrders, 4);
  assert.deepEqual(result.issues, []);
  assert.equal(driverFinancialTotals([row('ZERO', 200, 0, 0)]).verifiedInvoices, 1);
  assert.equal(moneyCents('9999999999999.99'), 999999999999999n);
  assert.match(displayCents(999999999999999999n), /9\.999\.999\.999\.999\.999,99/);
  assert.equal(moneyCents('1.001'), null);
  assert.equal(moneyCents('-1'), null);
});

test('uma NF com valores conflitantes e vínculos ambíguos de pedido exigem revisão', () => {
  const ambiguous = row('A', 501, 80, 70);
  const conflicting = row('C', 503, 100, 99);
  const noKey = row('D', 504, 310, 300, { nfe_key: '' });
  const matchedButUnidentified = row('D', 505, 315, 305);
  const result = driverFinancialTotals([
    ambiguous, row('A', 502, 85, 70), row('B', 502, 85, 75),
    conflicting, { ...conflicting, id: 'different-amount', invoice_amount: 101 },
    noKey, matchedButUnidentified,
  ]);
  assert.equal(result.invoiceTotal, 48000n);
  assert.equal(result.differentOrderTotal, 0n);
  assert.equal(result.comparedOrders, 0);
  assert.deepEqual(new Set(result.issues.map((issue) => issue.label)),
    new Set(['NF 503', 'NF 504', 'Pedido A', 'Pedido B', 'Pedido C', 'Pedido D']));
  assert.equal(displayCep('01234567'), 'CEP 01234-567');
  assert.equal(displayCep('01234-567'), 'CEP 01234-567');
  assert.equal(displayCep(''), 'CEP não informado');
  assert.equal(displayCep('CERTO'), 'CEP não informado');
});

test('gestor consulta a sequência do motorista e salva só o limite selecionado, com versão', () => {
  const demo = new DemoStore();
  const read = (driver: string) => demo.rpc('get_driver_operation', { p_driver: driver }) as DriverOperationData;
  const save = (driver: string, version: number, cents: string | null) =>
    demo.rpc('set_driver_cargo_limit', { p_driver: driver, p_version: version, p_limit_cents: cents });
  assert.equal(read(ana).limit_cents, null);
  assert.equal(read(ana).limit_version, 0);
  save(ana, 0, '123456');
  assert.equal(read(ana).limit_cents, 123456);
  assert.equal(read(bruno).limit_cents, null);
  assert.throws(() => save(ana, 0, null), /limite foi alterado/);
  save(ana, 1, null);
  assert.equal(read(ana).limit_cents, null);
  demo.choose(ana);
  assert.throws(() => read(ana), /gestor/);
  assert.throws(() => read(bruno), /gestor/);
  assert.throws(() => save(ana, 2, '100'), /gestor/);
  demo.choose(DEMO_MANAGER);
  const operation = read(ana);
  const group = buildDepartureGroups(operation.routes, operation.deliveries, operation.departures, ana, operation.orders)[0];
  assert.equal(group.entries.length, 10);
  assert.ok(group.entries.every(({ route }) => route.driver_id === ana));
  assert.equal(group.sequenceSource, undefined);
});

test('pedidos de uma rota retida e só visíveis ao gestor não deslocam a sequência salva do motorista', () => {
  const [first, second] = data.routes.filter((route) => route.driver_id === ana);
  const firstRows = data.deliveries.filter((delivery) => delivery.route_id === first.id);
  const secondRows = data.deliveries.filter((delivery) => delivery.route_id === second.id);
  const saved = [secondRows[0], firstRows[0], ...firstRows.slice(1), ...secondRows.slice(1)].map((delivery) => delivery.id);
  const retained = { ...firstRows[0], id: 'pending-review', position: 0 };
  const groups = buildDepartureGroups([{ ...first, released: false }, second], [...data.deliveries, retained], [], ana,
    [{ planned_date: first.planned_date, departure_id: null, source: 'manual', delivery_ids: saved }], new Set(saved));
  assert.deepEqual(groups[0].entries.map(({ delivery }) => delivery.id), [...saved, retained.id]);
  assert.equal(groups[0].sequenceSource, 'manual');
});

test('resposta financeira indisponível é distinta de limite nulo ou zero', () => {
  const summary = {number:1,invoice_cents:'100',limit_cents:null,delivery_count:1,redirected_count:0};
  assert.equal(confirmedSummaries([]),null);
  assert.equal(confirmedSummaries([{...summary,limit_cents:undefined}]),null);
  assert.equal(confirmedSummaries([{...summary,invoice_cents:'indisponível'}]),null);
  assert.deepEqual(confirmedSummaries([summary]),[summary]);
  assert.equal(confirmedSummaries([{...summary,limit_cents:'0'}])?.[0].limit_cents,'0');
});

test('NF em duas rotas conta uma vez no consolidado e uma vez em cada escopo individual', () => {
  const first = row('A',1,75,null,{id:'a',route_id:'origem-a'});
  const second = row('B',1,80,null,{id:'b',route_id:'origem-b'});
  assert.equal(invoiceCents([first,second]),8000n);
  assert.equal(invoiceCents([first]),7500n);
  assert.equal(invoiceCents([second]),8000n);
});
