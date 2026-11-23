import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { FileSource, PMTiles } from 'pmtiles';
import { NextRequest } from 'next/server';
import { DemoStore, seedGuarulhosDemo } from '../src/lib/demo';
import { pilotArchive, pilotBytes, pilotPage } from '../src/lib/guarulhos-pilot';
import { buildDepartureGroups } from '../src/lib/delivery-departures';
import { verifiedDeliveryCoordinates } from '../src/lib/driver-routes';
import { proxy } from '../src/proxy';

test('o recorte PMTiles fornece tiles reais de Guarulhos por leitura local do arquivo', async () => {
  const bytes = await readFile(new URL(`../public${pilotArchive}`, import.meta.url));
  assert.equal(bytes.byteLength, pilotBytes);
  const archive = new PMTiles(new FileSource(new File([new Uint8Array(bytes)], 'local.pmtiles')));
  const header = await archive.getHeader();
  assert.equal(header.maxZoom, 15);
  const z = 14;
  const x = Math.floor((-46.531 + 180) / 360 * 2 ** z);
  const lat = -23.468 * Math.PI / 180;
  const y = Math.floor((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * 2 ** z);
  assert.ok((await archive.getZxy(z, x, y))?.data.byteLength);
});

test('o retrato local mantém sequência, saídas, pedidos sem coordenadas e isolamento entre motoristas', () => {
  const demo = new DemoStore(undefined, true);
  const snapshot = demo.offlineSnapshot();
  const restored = new DemoStore({ getItem: () => snapshot, setItem: () => {} }, true);
  const state = seedGuarulhosDemo();
  const groups = buildDepartureGroups(state.routes, state.deliveries, state.delivery_departures, 'demo-driver-ana', state.departureOrders);
  assert.deepEqual(groups.map((group) => group.number), [1, 2]);
  assert.deepEqual(groups[0].entries.map(({ delivery }) => delivery.id), [
    'demo-stop-0-2', 'demo-stop-0-0', 'demo-stop-0-1', 'demo-stop-0-3',
  ]);
  assert.equal(verifiedDeliveryCoordinates(groups[0].entries[3].delivery), null);
  assert.deepEqual(restored.select('deliveries'), demo.select('deliveries'));
  assert.throws(() => restored.rpc('move_delivery_to_next_departure', {}), /somente para consulta/);
  restored.choose('demo-driver-bruno');
  assert.deepEqual(restored.select('deliveries').map((delivery) => delivery.id), ['demo-stop-2-0', 'demo-stop-2-1', 'demo-stop-2-2']);
});

test('o piloto permite recursos locais sem adicionar Supabase à demonstração', () => {
  const request = new NextRequest(new URL(pilotPage, 'https://app.example.invalid'));
  const policy = proxy(request).headers.get('content-security-policy');
  assert.match(policy ?? '', /connect-src 'self';/);
  assert.match(policy ?? '', /worker-src 'self' blob:/);
});
