import { pilotArchive, pilotBytes, pilotCache, pilotPage, pilotSnapshot } from './guarulhos-pilot';

const checksum = '35bb38046b35234242e228f51d21300da68b586145d409a60789f2a653d2902c';
const metadata = '/guarulhos/pacote-local.json';
const glyphs = ['0-255', '256-511', '8192-8447'];

export type OfflinePackage = { syncedAt: string; bytes: number };

export async function storedMap() {
  const entry = await window.caches?.match(pilotArchive, { cacheName: pilotCache });
  return entry?.blob();
}

export async function storedPackage(): Promise<OfflinePackage | null> {
  const entry = await window.caches?.match(metadata, { cacheName: pilotCache });
  if (!entry || !window.localStorage.getItem(pilotSnapshot)) return null;
  if (!await window.caches.match(pilotPage, { cacheName: pilotCache })) return null;
  if (!await window.caches.match(pilotArchive, { cacheName: pilotCache })) return null;
  return entry.json();
}

export async function removeOfflinePackage() {
  await window.caches.delete(pilotCache);
  window.localStorage.removeItem(pilotSnapshot);
}

async function getResource(path: string) {
  const response = await fetch(path, { cache: 'reload', redirect: 'error', signal: AbortSignal.timeout(90_000) });
  if (response.status !== 200) throw new Error('Um dos arquivos do pacote não pôde ser baixado.');
  return response;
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

export async function prepareOffline(snapshot: string, progress: (percent: number) => void): Promise<OfflinePackage> {
  if (!navigator.onLine) throw new Error('Conecte-se à internet para preparar o mapa.');
  if (!window.isSecureContext || !navigator.serviceWorker || !window.caches) {
    throw new Error('Este navegador precisa oferecer armazenamento local e Service Worker em HTTPS.');
  }
  if (navigator.storage?.estimate) {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota !== undefined && usage !== undefined && quota - usage < pilotBytes + 5_000_000) {
      throw new Error('Espaço insuficiente para o mapa e os arquivos da demonstração.');
    }
  }
  await navigator.serviceWorker.register('/demo-offline-sw.js', { scope: '/demo' });
  const registration = await navigator.serviceWorker.getRegistration(pilotPage);
  if (!registration?.active) {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('O acesso offline não foi ativado.')), 10_000)),
    ]);
  }
  const cache = await window.caches.open(pilotCache);
  try {
    const shell = await getResource(pilotPage);
    const files = [...shellAssets(await shell.clone().text()), '/grupo-petra.png', '/grupo-petra-simbolo.png',
      ...glyphs.map((range) => `/guarulhos/fonts/Noto%20Sans%20Regular/${range}.pbf`)];
    const archive = await getResource(pilotArchive);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let downloaded = 0;
    const reader = archive.body?.getReader();
    if (!reader) throw new Error('O download não pôde ser lido.');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      if (downloaded > pilotBytes) {
        await reader.cancel();
        throw new Error('Tamanho inesperado do arquivo cartográfico.');
      }
      chunks.push(new Uint8Array(value));
      progress(Math.floor(downloaded / pilotBytes * 90));
    }
    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
      .map((value) => value.toString(16).padStart(2, '0')).join('');
    if (blob.size !== pilotBytes || hash !== checksum) throw new Error('Falha ao conferir a integridade do arquivo cartográfico.');
    await cache.put(pilotArchive, new Response(blob));

    let bytes = blob.size + new Blob([snapshot]).size;
    for (let index = 0; index < files.length; index += 5) {
      const batch = await Promise.all(files.slice(index, index + 5).map(async (path) => {
        const response = await getResource(path);
        const size = (await response.clone().blob()).size;
        await cache.put(path, response);
        return size;
      }));
      bytes += batch.reduce((sum, size) => sum + size, 0);
      progress(Math.min(99, 90 + Math.floor((index + 5) / files.length * 9)));
    }
    bytes += (await shell.clone().blob()).size;
    const pack = { syncedAt: new Date().toISOString(), bytes };
    await cache.put(metadata, Response.json(pack));
    window.localStorage.setItem(pilotSnapshot, snapshot);
    await cache.put(pilotPage, shell);
    progress(100);
    return pack;
  } catch (error) {
    await removeOfflinePackage();
    throw error;
  }
}
