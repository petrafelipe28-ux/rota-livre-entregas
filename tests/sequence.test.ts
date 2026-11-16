import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reorder, selectSequence, nextDelivery } from '../src/lib/sequence';
import type { Delivery } from '../src/lib/types';
const make = (id: string, position: number, status = 'pending') =>
  ({ id, position, status }) as Delivery;
test('botões/drag reorganizam mantendo concluídas nos mesmos índices', () => {
  const original = [
    make('a', 1),
    make('b', 2, 'delivered'),
    make('c', 3),
    make('d', 4),
  ];
  const moved = reorder(original, 'd', 0);
  assert.deepEqual(
    moved.map((x) => x.id),
    ['d', 'b', 'a', 'c'],
  );
  assert.deepEqual(
    moved.map((x) => x.position),
    [1, 2, 3, 4],
  );
  assert.equal(original[0].id, 'a');
  assert.deepEqual(reorder(original, 'b', 0), original);
  assert.deepEqual(reorder(original, 'd', 1), original);
});
test('seleção de sequência pelo mapa preenche as posições restantes', () => {
  const original = [
    make('a', 1),
    make('b', 2, 'delivered'),
    make('c', 3),
    make('d', 4),
  ];
  assert.deepEqual(
    selectSequence(original, ['d', 'c', 'a']).map((x) => x.id),
    ['d', 'b', 'c', 'a'],
  );
  assert.deepEqual(
    selectSequence(original, ['d', 'd', 'unknown']).map((x) => x.id),
    ['d', 'b', 'a', 'c'],
  );
});
test('próxima entrega respeita a sequência escolhida mesmo com outra parada em andamento', () => {
  const items = [
    make('a', 1, 'failed'),
    make('b', 2, 'pending'),
    make('c', 3, 'in_progress'),
  ];
  assert.equal(nextDelivery(items)?.id, 'b');
  assert.equal(nextDelivery([make('a', 1, 'delivered')]), undefined);
});
