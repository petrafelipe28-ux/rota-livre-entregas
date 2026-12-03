import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remainingThirdDeparture } from '../src/lib/remaining-third-departure';
import type { DepartureGroup } from '../src/lib/delivery-departures';

function group(number: number, ids: [string, string][], driverId = 'a'): DepartureGroup {
  return { number, driverId, date: '2026-12-02', key: String(number), plan: null, future: false,
    entries: ids.map(([id,status]) => ({ delivery: {id,status}, route: {id:'r'+number} })) } as DepartureGroup;
}
test('seleciona pendentes da terceira na ordem salva e inclui anteriores apenas quando escolhidas', () => {
  const groups = [group(1,[['a','pending']]),group(2,[['b','pending'],['c','delivered']]),
    group(3,[['d','pending'],['e','delivered'],['f','pending']]),group(4,[['g','pending']]),group(3,[['z','pending']],'outro')];
  assert.deepEqual(remainingThirdDeparture(groups,'a','2026-12-02').map(x=>x.delivery.id),['d','f']);
  assert.deepEqual(remainingThirdDeparture(groups,'a','2026-12-02',['b']).map(x=>x.delivery.id),['b','d','f']);
  assert.throws(()=>remainingThirdDeparture(groups,'a','2026-12-02',['c']),/não está disponível/);
  assert.throws(()=>remainingThirdDeparture(groups,'a','2026-12-02',['a','a']),/mais de uma vez/);
});

test('mantém a sequência fornecida entre rotas e rejeita entregas repetidas', () => {
  const third = group(3,[['p2','pending'],['p1','pending']]);
  third.entries[1].route.id = 'outra-rota';
  assert.deepEqual(remainingThirdDeparture([third],'a','2026-12-02').map(x=>x.delivery.id),['p2','p1']);
  third.entries.push(third.entries[0]);
  assert.throws(()=>remainingThirdDeparture([third],'a','2026-12-02'),/duplicada/);
});
