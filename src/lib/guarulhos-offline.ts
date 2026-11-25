import { mapWorkerUrl } from './guarulhos-worker';
import { pilotArchive, pilotCache, pilotPage, pilotSnapshot } from './guarulhos-pilot';
import { initialMap, manifestPath, needsCheck, parseManifest, validateMap, type MapManifest } from './guarulhos-version';

export const mapStateKey = 'rota-livre:guarulhos:v2:cartografia';
const mapCache = 'rota-livre-guarulhos-cartografia-v2';
const shellVersion = '/guarulhos/leitor-offline-v4';
const glyphs = ['0-255', '256-511', '8192-8447'];
type Installed = MapManifest & { legacy?: boolean };
export type Cartography = {
  active?: Installed; previous?: Installed; available?: MapManifest; lastCheck?: number;
  metrics?: { checkMs?: number; downloadMs?: number; hashMs?: number; activationMs?: number; transferredBytes?: number; avoidedDownloads?: number };
};
type Progress = { phase: 'download' | 'validate'; percent: number };
const assetKey = (map: MapManifest) => `/guarulhos/local-${map.sha256}.pmtiles`;

function requireOnline() {
  if (!navigator.onLine) throw new Error('Conecte-se à internet para continuar.');
}

function exclusive<T>(work: () => Promise<T>) {
  if (!navigator.locks) throw new Error('Este navegador não oferece atualização segura entre abas.');
  return navigator.locks.request(mapStateKey, work);
}

function saveCartography(state: Cartography) {
  window.localStorage.setItem(mapStateKey, JSON.stringify(state));
  window.dispatchEvent(new Event('guarulhos-cartography'));
  return state;
}

export async function readCartography(): Promise<Cartography> {
  const raw = window.localStorage.getItem(mapStateKey);
  if (raw) {
    const state: Cartography = JSON.parse(raw);
    if (state.active && !await mapEntry(state.active)) {
      const previous = state.previous && await mapEntry(state.previous) ? state.previous : undefined;
      return { ...state, active: previous, previous: undefined, available: state.active };
    }
    return state;
  }
  const legacy = await window.caches?.match(pilotArchive, { cacheName: pilotCache });
  return legacy ? { active: { ...initialMap, legacy: true } } : {};
}

export async function storedMap(map: Installed | undefined) {
  return (await mapEntry(map))?.blob();
}

async function mapEntry(map: Installed | undefined) {
  if (!map) return undefined;
  return window.caches?.match(map.legacy ? pilotArchive : assetKey(map), {
    cacheName: map.legacy ? pilotCache : mapCache,
  });
}

export async function checkMap(force = false) {
  return exclusive(async () => {
    const state = await readCartography();
    if (!force && !needsCheck(state.lastCheck, Date.now())) return state;
    requireOnline();
    return checkPublished(state);
  });
}

async function checkPublished(state: Cartography) {
  const start = performance.now();
  const response = await getResource(manifestPath);
  const published = parseManifest(await response.json());
  if (state.active?.version === published.version && state.active.sha256 !== published.sha256) {
    throw new Error('A versão publicada foi reutilizada com outro SHA-256. Publique um identificador novo.');
  }
  const same = state.active?.sha256 === published.sha256;
  return saveCartography({ ...state, active: same ? { ...published, legacy: state.active?.legacy } : state.active,
    lastCheck: Date.now(), available: same ? undefined : published,
    metrics: { ...state.metrics, checkMs: performance.now() - start,
      avoidedDownloads: (state.metrics?.avoidedDownloads ?? 0) + (same ? 1 : 0) },
  });
}

async function getResource(path: string) {
  const response = await fetch(path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(90_000) });
  if (response.status !== 200) throw new Error('Um dos arquivos do pacote não pôde ser baixado.');
  return response;
}

async function downloadMap(manifest: MapManifest, progress: (value: Progress) => void) {
  const reader = (await getResource(manifest.url)).body?.getReader();
  if (!reader) throw new Error('O download não pôde ser lido.');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > manifest.bytes) {
      await reader.cancel();
      throw new Error('Tamanho incorreto do arquivo cartográfico.');
    }
    chunks.push(new Uint8Array(value));
    progress({ phase: 'download', percent: Math.floor(received / manifest.bytes * 100) });
  }
  return new Blob(chunks, { type: 'application/octet-stream' });
}

export async function installMap(
  progress: (value: Progress) => void,
  verifyRendering: (blob: Blob, digest: string) => Promise<void>,
  prepareShell: () => Promise<void>,
) {
  return exclusive(async () => {
    requireOnline();
    let state = await readCartography();
    if (!state.available && !state.active) state = await checkPublished(state);
    const target = state.available;
    if (!target || target.sha256 === state.active?.sha256) return state;
    const retained = target.sha256 === state.previous?.sha256 ? await storedMap(state.previous) : undefined;
    if (!retained) {
      const { quota, usage } = await navigator.storage?.estimate?.() ?? {};
      if (quota !== undefined && usage !== undefined && quota - usage < target.bytes + (state.active ? 0 : 5_000_000)) {
        throw new Error('Espaço insuficiente. O mapa instalado continua disponível.');
      }
    }
    const started = performance.now();
    const blob = retained ?? await downloadMap(target, progress);
    const downloadMs = performance.now() - started;
    progress({ phase: 'validate', percent: 100 });
    const hashMs = await validateMap(blob, target);
    if (!state.active || state.active.legacy) await prepareShell();
    await verifyRendering(blob, target.sha256);
    const activation = performance.now();
    const cache = await window.caches.open(mapCache);
    await cache.put(assetKey(target), new Response(blob));
    let active: Cartography;
    try {
      active = saveCartography({ ...state, active: target, previous: state.active, available: undefined,
        metrics: { ...state.metrics, downloadMs, hashMs, activationMs: performance.now() - activation,
          transferredBytes: retained ? 0 : blob.size,
          avoidedDownloads: (state.metrics?.avoidedDownloads ?? 0) + (retained ? 1 : 0) },
      });
    } catch (error) {
      if (!retained) await cache.delete(assetKey(target)).catch(() => {});
      throw error;
    }
    try {
      for (const entry of await cache.keys()) {
        const path = new URL(entry.url).pathname;
        if (path !== assetKey(target) && (!active.previous || path !== assetKey(active.previous))) {
          await cache.delete(entry);
        }
      }
      if (!active.previous?.legacy) await (await window.caches.open(pilotCache)).delete(pilotArchive);
    } catch { /* A limpeza pode ser retomada na próxima instalação. */ }
    return active;
  });
}

export async function recoverMap(digest: string) {
  return exclusive(async () => {
    const state = await readCartography();
    if (state.active?.sha256 !== digest || !state.previous || !await storedMap(state.previous)) return state;
    return saveCartography({ ...state, active: state.previous, previous: undefined, available: state.active });
  });
}

export async function removeOfflinePackage() {
  return exclusive(async () => {
    const state = await readCartography();
    await window.caches.delete(mapCache);
    await window.caches.delete(pilotCache);
    window.localStorage.removeItem(pilotSnapshot);
    return saveCartography({ lastCheck: state.lastCheck, available: state.available ?? state.active, metrics: state.metrics });
  });
}

function shellAssets(html: string) {
  const page = new DOMParser().parseFromString(html, 'text/html');
  const resources = performance.getEntriesByType('resource').map((resource) => resource.name);
  const links = [...page.querySelectorAll('script[src], link[href]')].map((element) =>
    element.getAttribute('src') ?? element.getAttribute('href') ?? '');
  return [...new Set([...resources, ...links].map((path) => new URL(path, location.origin))
    .filter((url) => url.origin === location.origin && url.pathname.startsWith('/_next/static/'))
    .map((url) => url.pathname + url.search))];
}

export async function prepareOfflineShell() {
  if (!window.isSecureContext || !navigator.serviceWorker || !window.caches) {
    throw new Error('Este navegador precisa oferecer armazenamento local e Service Worker em HTTPS.');
  }
  await navigator.serviceWorker.register('/demo-offline-sw.js', { scope: '/demo' });
  if (!(await navigator.serviceWorker.getRegistration(pilotPage))?.active) {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('O acesso offline não foi ativado.')), 10_000)),
    ]);
  }
  const cache = await window.caches.open(pilotCache);
  const shell = await getResource(pilotPage);
  const files = [...shellAssets(await shell.clone().text()), new URL(mapWorkerUrl, location.origin).pathname, '/grupo-petra.png', '/grupo-petra-simbolo.png',
    ...glyphs.map((range) => `/guarulhos/fonts/Noto%20Sans%20Regular/${range}.pbf`)];
  for (let index = 0; index < files.length; index += 5) {
    await Promise.all(files.slice(index, index + 5).map(async (path) => {
      if (!await cache.match(path)) await cache.put(path, await getResource(path));
    }));
  }
  await cache.put(pilotPage, shell);
  await cache.put(shellVersion, new Response('2'));
  await cache.delete('/guarulhos/pacote-local.json');
}

export async function ensureOfflineShell() {
  return exclusive(async () => {
    if (!await window.caches.match(shellVersion, { cacheName: pilotCache })) await prepareOfflineShell();
  });
}
