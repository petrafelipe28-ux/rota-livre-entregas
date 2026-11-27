'use client';
import { useEffect, useRef, useState } from 'react';
import { mapWorkerUrl } from '@/lib/guarulhos-worker';
import * as maplibregl from 'maplibre-gl';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { PMTiles, Protocol } from 'pmtiles';
import { LocateFixed, MapPin } from 'lucide-react';
import type { DeliveryMapProps } from './delivery-map';
import { demoStore, guarulhosDeliveriesSyncTime, saveGuarulhosDeliveries } from '@/lib/demo';
import { verifiedDeliveryCoordinates } from '@/lib/driver-routes';
import { checkMap, ensureOfflineShell, installMap, mapStateKey, prepareOfflineShell, readCartography, recoverMap, removeOfflinePackage, storedMap, type Cartography } from '@/lib/guarulhos-offline';
import { initialMap, manifestPath, mapFile } from '@/lib/guarulhos-version';
import { pilotSnapshot } from '@/lib/guarulhos-pilot';
import 'maplibre-gl/dist/maplibre-gl.css';

const protocol = new Protocol();
maplibregl.setWorkerUrl(mapWorkerUrl);
maplibregl.addProtocol('pmtiles', protocol.tile);
const bounds: maplibregl.LngLatBoundsLike = [[-46.610, -23.525], [-46.310, -23.290]];
const center: maplibregl.LngLatLike = [-46.510, -23.454];
const layers: LayerSpecification[] = [
  { id: 'fundo', type: 'background', paint: { 'background-color': '#f5f3ee' } },
  { id: 'parques', type: 'fill', source: 'base', 'source-layer': 'landuse',
    filter: ['in', ['get', 'kind'], ['literal', ['park', 'forest', 'nature_reserve', 'wood', 'grass', 'recreation_ground']]],
    paint: { 'fill-color': '#c9dfba' } },
  { id: 'agua', type: 'fill', source: 'base', 'source-layer': 'water',
    filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#b6d9ea' } },
  { id: 'edificios', type: 'fill', source: 'base', 'source-layer': 'buildings', minzoom: 14,
    paint: { 'fill-color': '#e8e3dc' } },
  { id: 'ruas-contorno', type: 'line', source: 'base', 'source-layer': 'roads', minzoom: 11,
    paint: { 'line-color': '#d8d2c8', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 16, 5] } },
  { id: 'ruas', type: 'line', source: 'base', 'source-layer': 'roads', minzoom: 10,
    paint: { 'line-color': ['match', ['get', 'kind'], 'highway', '#edba66', 'major_road', '#f5dba2', '#fffdfa'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 16, 4] } },
  { id: 'nomes-vias', type: 'symbol', source: 'base', 'source-layer': 'roads', minzoom: 13,
    filter: ['has', 'name'],
    layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 11 },
    paint: { 'text-color': '#554d43', 'text-halo-color': '#fffdfa', 'text-halo-width': 1.5 } },
  { id: 'nomes-lugares', type: 'symbol', source: 'base', 'source-layer': 'places', minzoom: 9,
    filter: ['all', ['has', 'name'], ['<=', ['coalesce', ['get', 'min_zoom'], 10], ['zoom']]],
    layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'],
      'text-size': ['match', ['get', 'kind'], 'locality', 17, 13] },
    paint: { 'text-color': '#463d32', 'text-halo-color': '#fffdfa', 'text-halo-width': 2 } },
];

function style(key: string): StyleSpecification {
  return {
    version: 8,
    glyphs: `${location.origin}/guarulhos/fonts/{fontstack}/{range}.pbf`,
    sources: { base: { type: 'vector', url: `pmtiles://${key}`, attribution:
      '<a href="https://openstreetmap.org/copyright">© OpenStreetMap</a> · <a href="https://protomaps.com">Protomaps</a>' } },
    layers,
  };
}

const megabytes = (size: number) => `${(size / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

async function verifyRendering(blob: Blob, digest: string) {
  const source = mapFile(blob, `prova-${digest}`);
  const key = source.source.getKey();
  const element = document.createElement('div');
  element.style.cssText = 'position:fixed;left:-400px;width:300px;height:240px;visibility:hidden';
  document.body.append(element);
  protocol.add(source);
  let map: maplibregl.Map | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    map = new maplibregl.Map({ container: element, style: style(key), center: [-46.531, -23.468],
      zoom: 14, interactive: false, attributionControl: false, fadeDuration: 0 });
    const probe = map;
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('O MapLibre não conseguiu abrir o novo mapa.')), 12_000);
      probe.once('idle', () => {
        if (probe.querySourceFeatures('base', { sourceLayer: 'roads' }).length) resolve();
        else reject(new Error('O MapLibre não encontrou ruas no novo pacote.'));
      });
    });
  } finally {
    clearTimeout(timeout);
    map?.remove();
    protocol.tiles.delete(key);
    element.remove();
  }
}

export default function GuarulhosMap({ items, selected, nextId, onSelect, centerSelected }: DeliveryMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<maplibregl.Map | null>(null);
  const selection = useRef(onSelect);
  const [offline, setOffline] = useState(false);
  const [maps, setMaps] = useState<Cartography>({});
  const [syncedAt, setSyncedAt] = useState<string>();
  const [progress, setProgress] = useState<{ phase: 'download' | 'validate'; percent: number }>();
  const [checking, setChecking] = useState(false);
  const [readyMap, setReadyMap] = useState<maplibregl.Map | null>(null);
  const [mapError, setMapError] = useState('');
  const [error, setError] = useState('');
  const visible = items.filter((item) => verifiedDeliveryCoordinates(item));
  const ready = readyMap !== null;
  const offlineWithoutPackage = offline && !maps.active;
  const activeDigest = maps.active?.sha256;

  useEffect(() => { selection.current = onSelect; }, [onSelect]);
  useEffect(() => {
    if (ready && activeDigest && !offline && navigator.onLine) void ensureOfflineShell().catch(() => {});
  }, [ready, activeDigest, offline]);
  useEffect(() => {
    let current: AbortController | undefined;
    const monitor = () => {
      current?.abort();
      if (!navigator.onLine) {
        setOffline(true);
        return;
      }
      const controller = new AbortController();
      current = controller;
      void fetch(manifestPath, {
        method: 'HEAD', cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      }).then((response) => {
        if (!controller.signal.aborted) setOffline(!response.ok || response.redirected);
      }).catch(() => {
        if (!controller.signal.aborted) setOffline(true);
      });
    };
    monitor();
    const reload = () => {
      void readCartography().then(setMaps).catch(() => {});
      setSyncedAt(guarulhosDeliveriesSyncTime());
    };
    const changed = (event: StorageEvent) => {
      if (event.key === mapStateKey || event.key === pilotSnapshot || event.key === null) reload();
    };
    reload();
    const timer = window.setInterval(monitor, 20_000);
    window.addEventListener('online', monitor);
    window.addEventListener('offline', monitor);
    window.addEventListener('storage', changed);
    window.addEventListener('guarulhos-cartography', reload);
    window.addEventListener('guarulhos-deliveries-synced', reload);
    return () => {
      current?.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', monitor);
      window.removeEventListener('offline', monitor);
      window.removeEventListener('storage', changed);
      window.removeEventListener('guarulhos-cartography', reload);
      window.removeEventListener('guarulhos-deliveries-synced', reload);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;
    let localKey: string | undefined;
    async function open() {
      try {
        const state = await readCartography();
        const local = await storedMap(state.active);
        if (disposed || !container.current) return;
        setReadyMap(null);
        if (!local && offlineWithoutPackage) {
          setMapError('Prepare o mapa com internet para poder consultá-lo offline.');
          return;
        }
        const remote = new URL(state.available?.url ?? initialMap.url, location.origin).href;
        const source = local && state.active ? mapFile(local, state.active.sha256) : new PMTiles(remote);
        if (local) localKey = source.source.getKey();
        protocol.add(source);
        const map = new maplibregl.Map({
          container: container.current, style: style(source.source.getKey()), center, zoom: 11.65,
          minZoom: 10, maxZoom: 17, maxBounds: bounds, attributionControl: false,
          dragRotate: false, pitchWithRotate: false, fadeDuration: 0,
        });
        instance.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
        map.addControl(new maplibregl.ScaleControl(), 'bottom-left');
        map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
        map.once('load', () => {
          if (!disposed) {
            setMapError('');
            setReadyMap(map);
          }
        });
        let recovering = false;
        map.on('error', (event) => {
          if (!disposed && !map.isStyleLoaded() && !/glyph/i.test(event.error.message)) {
            setMapError('Base cartográfica indisponível. Consulte as paradas na lista.');
            if (!recovering && state.active && state.previous) {
              recovering = true;
              void recoverMap(state.active.sha256).then(setMaps).catch(() => {});
            }
          }
        });
        observer = new ResizeObserver(() => map.resize());
        observer.observe(container.current);
      } catch {
        if (!disposed) setMapError('Mapa indisponível neste navegador. Consulte as paradas na lista.');
      }
    }
    void open();
    return () => {
      disposed = true;
      observer?.disconnect();
      instance.current?.remove();
      instance.current = null;
      if (localKey) protocol.tiles.delete(localKey);
    };
  }, [activeDigest, offlineWithoutPackage]);

  useEffect(() => {
    const map = instance.current;
    if (!map || map !== readyMap) return;
    const markers = items.filter((item) => verifiedDeliveryCoordinates(item)).map((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = ['stop-marker', item.status, selected === item.id && 'selected', nextId === item.id && 'next'].filter(Boolean).join(' ');
      button.textContent = String(item.position);
      button.title = `Parada ${item.position} · ${item.customer}`;
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => selection.current(item.id));
      return new maplibregl.Marker({ element: button, anchor: 'bottom' }).setLngLat([item.lng!, item.lat!]).addTo(map);
    });
    const focus = centerSelected && items.find((item) => item.id === selected && verifiedDeliveryCoordinates(item));
    if (focus) map.jumpTo({ center: [focus.lng!, focus.lat!], zoom: Math.max(map.getZoom(), 14) });
    return () => markers.forEach((marker) => marker.remove());
  }, [items, readyMap, selected, nextId, centerSelected]);

  async function prepare() {
    setError('');
    setProgress({ phase: 'download', percent: 0 });
    try {
      const state = await installMap(setProgress, verifyRendering, prepareOfflineShell);
      setMapError('');
      setMaps(state);
      const actor = demoStore().session()?.user.id;
      if (actor) saveGuarulhosDeliveries(actor);
    } catch (problem) {
      setError(problem instanceof Error ? problem.name === 'QuotaExceededError'
        ? 'O navegador ficou sem espaço. Libere armazenamento e tente novamente.'
        : problem.message : 'Não foi possível preparar o mapa. Tente novamente.');
    } finally {
      setProgress(undefined);
    }
  }

  async function verify() {
    setChecking(true);
    setError('');
    try { setMaps(await checkMap(true)); }
    catch (problem) { setError((problem as Error).message); }
    finally { setChecking(false); }
  }

  async function remove() {
    if (!window.confirm('Apagar a cartografia e os pedidos preparados neste navegador?')) return;
    try {
      const state = await removeOfflinePackage();
      setMapError('');
      setReadyMap(null);
      setMaps(state);
      setSyncedAt(undefined);
    } catch {
      setError('Não foi possível apagar o pacote neste navegador.');
    }
  }

  return <div className="map-shell guarulhos-map">
    <div className="map-canvas" ref={container} aria-label="Mapa de ruas de Guarulhos e paradas fictícias" data-map-ready={ready} />
    <div className="map-heading">
      <span><MapPin size={17} /> Guarulhos</span>
      <button className="icon-btn" type="button" aria-label="Visão geral de Guarulhos" onClick={() => instance.current?.jumpTo({ center, zoom: 11.65 })}><LocateFixed size={19} /></button>
    </div>
    {mapError && <p className="notice error" role="alert">{mapError}</p>}
    <div className="guarulhos-offline">
     {progress && (
    <label>
      Preparação do mapa
      <progress max={100} value={progress.percent} />
      {progress.percent}%
    </label>
  )}

  <button
    type="button"
    className="btn secondary"
    disabled={offline || !!progress || checking}
    onClick={verify}
  >
    Verificar atualização
  </button>

  {(!maps.active || maps.available) && (
    <button
      type="button"
      className="btn secondary"
      disabled={offline || !!progress || checking || !ready}
      onClick={prepare}
    >
      {maps.active ? 'Baixar atualização' : 'Preparar mapa offline'}
    </button>
  )}

  {maps.active && (
    <button
      type="button"
      className="btn secondary"
      disabled={!!progress || checking}
      onClick={remove}
    >
      Apagar mapa offline
    </button>
  )}

  {error && (
    <p className="notice error" role="alert">
      {error}
    </p>
  )}
</div>
      <strong>Mapa offline de Guarulhos</strong>
      {offline && <strong>Modo offline</strong>}
      <p>Cartografia real de Guarulhos · OpenStreetMap e Protomaps</p>
      <p>Pedidos fictícios sem localização validada ficam na lista de paradas.</p>
      <p role="status">{progress ? (progress.phase === 'validate' ? 'Validando a cartografia…' : 'Baixando cartografia…')
        : checking ? 'Verificando atualização…' : error ? 'Erro na atualização.' : maps.available && maps.active ? 'Atualização disponível.'
          : maps.active && maps.lastCheck && !offline ? 'Mapa atualizado.' : maps.active ? 'Mapa disponível offline.' : 'Nenhum pacote offline preparado.'}</p>
      <p>{maps.active ? `Versão instalada ${maps.active.version} · ${megabytes(maps.active.bytes)}` : 'Versão instalada —'}</p>
      <p>Última verificação {maps.lastCheck ? new Date(maps.lastCheck).toLocaleString('pt-BR') : '—'}</p>
      <p>Última sincronização das entregas {syncedAt ? new Date(syncedAt).toLocaleString('pt-BR') : '—'}</p>
      {(!maps.active || maps.available) && <p>Espaço estimado {megabytes((maps.available ?? initialMap).bytes + (maps.active ? 0 : 5_000_000))}</p>}
      {progress && <label>Preparação do mapa <progress max={100} value={progress.percent} /> {progress.percent}%</label>}
      <button type="button" className="btn secondary" disabled={offline || !!progress || checking} onClick={verify}>Verificar atualização</button>
      {(!maps.active || maps.available) && <button type="button" className="btn secondary"
        disabled={offline || !!progress || checking || !ready} onClick={prepare}>
        {maps.active ? 'Baixar atualização' : 'Preparar mapa offline'}
      </button>}
      {maps.active && <button type="button" className="btn secondary" disabled={!!progress || checking} onClick={remove}>Apagar mapa offline</button>}
      {error && <p className="notice error" role="alert">{error}</p>}
      {items.length > visible.length && <p>{items.length - visible.length} entrega(s) sem coordenadas verificadas. Consulte a lista.</p>}
    </div>
  </div>;
}
