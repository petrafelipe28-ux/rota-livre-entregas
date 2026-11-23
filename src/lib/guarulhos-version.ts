import { FileSource, PMTiles, TileType } from 'pmtiles';
import initialManifest from '../../public/guarulhos-map-manifest.json';

export const initialMap = initialManifest;
export type MapManifest = typeof initialManifest;
export const checkInterval = 30 * 24 * 60 * 60 * 1000;
export const manifestPath = '/guarulhos-map-manifest.json';

export function parseManifest(raw: unknown): MapManifest {
  const value = raw as Partial<MapManifest> | null;
  if (!value || value.region !== initialMap.region || typeof value.version !== 'string'
    || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value.version)
    || typeof value.publishedAt !== 'string' || !Number.isFinite(Date.parse(value.publishedAt))
    || typeof value.url !== 'string' || !/^\/guarulhos\/[a-z0-9][a-z0-9._-]*\.pmtiles$/i.test(value.url)
    || !Number.isSafeInteger(value.bytes) || value.bytes! < 127 || value.bytes! > 100_000_000
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)
    || !Number.isInteger(value.minimumReader) || value.minimumReader! < 1 || value.minimumReader! > 1
    || value.license !== initialMap.license || typeof value.attribution !== 'string'
    || !value.attribution.includes('OpenStreetMap') || !value.attribution.includes('Protomaps')) {
    throw new Error('O manifesto do mapa é inválido ou exige um leitor mais recente.');
  }
  return value as MapManifest;
}

export function needsCheck(lastCheck: number | undefined, now: number) {
  return lastCheck === undefined || now < lastCheck || now - lastCheck >= checkInterval;
}

export function mapFile(blob: Blob, digest: string) {
  return new PMTiles(new FileSource(new File([blob], `guarulhos-${digest}.pmtiles`)));
}

export async function validateMap(blob: Blob, manifest: MapManifest) {
  if (blob.size !== manifest.bytes) throw new Error('Tamanho incorreto do arquivo cartográfico.');
  const started = performance.now();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
    .map((value) => value.toString(16).padStart(2, '0')).join('');
  const hashMs = performance.now() - started;
  if (hash !== manifest.sha256) throw new Error('O SHA-256 do mapa não confere.');
  const file = mapFile(blob, manifest.sha256);
  try {
    const header = await file.getHeader();
    const z = 14;
    if (header.specVersion !== 3 || header.tileType !== TileType.Mvt || header.minZoom > z || header.maxZoom < z
      || header.minLon > -46.531 || header.maxLon < -46.401 || header.minLat > -23.468 || header.maxLat < -23.417) throw Error();
    const metadata = await file.getMetadata() as { vector_layers?: { id: string }[] };
    if (!['roads', 'places'].every((id) => metadata.vector_layers?.some((layer) => layer.id === id))) throw Error();
    const x = Math.floor((-46.531 + 180) / 360 * 2 ** z);
    const y = Math.floor((1 - Math.asinh(Math.tan(-23.468 * Math.PI / 180)) / Math.PI) / 2 * 2 ** z);
    if (!(await file.getZxy(z, x, y))?.data.byteLength) throw Error();
  } catch {
    throw new Error('PMTiles inválido ou sem os dados essenciais de Guarulhos.');
  }
  return hashMs;
}
