'use client';
import { useEffect, useRef, useState } from 'react';
import maplibregl, { type LayerSpecification, type StyleSpecification } from 'maplibre-gl';
import { FileSource, PMTiles, Protocol } from 'pmtiles';
import { LocateFixed, MapPin } from 'lucide-react';
import type { DeliveryMapProps } from './delivery-map';
import { demoStore } from '@/lib/demo';
import { verifiedDeliveryCoordinates } from '@/lib/driver-routes';
import { prepareOffline, removeOfflinePackage, storedMap, storedPackage, type OfflinePackage } from '@/lib/guarulhos-offline';
import { pilotArchive, pilotBytes } from '@/lib/guarulhos-pilot';
import 'maplibre-gl/dist/maplibre-gl.css';

const protocol = new Protocol();
maplibregl.addProtocol('pmtiles', protocol.tile);
const bounds: maplibregl.LngLatBoundsLike = [[-46.610, -23.525], [-46.310, -23.290]];
const center: maplibregl.LngLatLike = [-46.478, -23.427];
const layers: LayerSpecification[] = [
  { id: 'fundo', type: 'background', paint: { 'background-color': '#f2eee7' } },
  { id: 'parques', type: 'fill', source: 'base', 'source-layer': 'landuse',
    filter: ['in', ['get', 'kind'], ['literal', ['park', 'forest', 'nature_reserve', 'wood', 'grass', 'recreation_ground']]],
    paint: { 'fill-color': '#dae5cd' } },
  { id: 'agua', type: 'fill', source: 'base', 'source-layer': 'water',
    filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#bddbe8' } },
  { id: 'edificios', type: 'fill', source: 'base', 'source-layer': 'buildings', minzoom: 14,
    paint: { 'fill-color': '#e6ded2' } },
  { id: 'ruas-contorno', type: 'line', source: 'base', 'source-layer': 'roads', minzoom: 11,
    paint: { 'line-color': '#c7bba9', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 16, 5] } },
  { id: 'ruas', type: 'line', source: 'base', 'source-layer': 'roads', minzoom: 10,
    paint: { 'line-color': ['match', ['get', 'kind'], 'highway', '#eeb370', 'major_road', '#f8d8a4', '#fffdfa'],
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

export default function GuarulhosMap({ items, selected, nextId, onSelect, centerSelected }: DeliveryMapProps) {
  const container = useRef<HTMLDivElement>(null);
  const instance = useRef<maplibregl.Map | null>(null);
  const selection = useRef(onSelect);
  const [offline, setOffline] = useState(false);
  const [saved, setSaved] = useState<OfflinePackage | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [readyMap, setReadyMap] = useState<maplibregl.Map | null>(null);
  const [mapError, setMapError] = useState('');
  const [error, setError] = useState('');
  const visible = items.filter((item) => verifiedDeliveryCoordinates(item));
  const ready = readyMap !== null;
  const offlineWithoutPackage = offline && !saved;

  useEffect(() => { selection.current = onSelect; }, [onSelect]);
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
      void fetch(pilotArchive, {
        method: 'HEAD', cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      }).then((response) => {
        if (!controller.signal.aborted) setOffline(!response.ok || response.redirected);
      }).catch(() => {
        if (!controller.signal.aborted) setOffline(true);
      });
    };
    monitor();
    void storedPackage().then(setSaved).catch(() => setSaved(null));
    const timer = window.setInterval(monitor, 20_000);
    window.addEventListener('online', monitor);
    window.addEventListener('offline', monitor);
    return () => {
      current?.abort();
      window.clearInterval(timer);
      window.removeEventListener('online', monitor);
      window.removeEventListener('offline', monitor);
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;
    let localKey: string | undefined;
    async function open() {
      try {
        const local = await storedMap().catch(() => undefined);
        if (disposed || !container.current) return;
        if (!local && offlineWithoutPackage) {
          setMapError('Prepare o mapa com internet para poder consultá-lo offline.');
          return;
        }
        const remote = new URL(pilotArchive, location.origin).href;
        const source = local ? new PMTiles(new FileSource(new File([local], 'guarulhos-local.pmtiles'))) : new PMTiles(remote);
        if (local) localKey = source.source.getKey();
        protocol.add(source);
        const map = new maplibregl.Map({
          container: container.current, style: style(source.source.getKey()), center, zoom: 11.2,
          minZoom: 10, maxZoom: 17, maxBounds: bounds, attributionControl: false,
          dragRotate: false, pitchWithRotate: false, fadeDuration: 0,
        });
        instance.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        map.addControl(new maplibregl.ScaleControl(), 'bottom-left');
        map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
        map.once('load', () => {
          if (!disposed) {
            setMapError('');
            setReadyMap(map);
          }
        });
        map.on('error', (event) => {
          if (!disposed && !map.isStyleLoaded() && !/glyph/i.test(event.error.message)) {
            setMapError('Base cartográfica indisponível. Consulte as paradas na lista.');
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
  }, [saved, offlineWithoutPackage]);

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
    setProgress(0);
    try {
      const pack = await prepareOffline(demoStore().offlineSnapshot(), setProgress);
      setMapError('');
      setReadyMap(null);
      setSaved(pack);
    } catch (problem) {
      setError(problem instanceof Error ? problem.name === 'QuotaExceededError'
        ? 'O navegador ficou sem espaço. Libere armazenamento e tente novamente.'
        : problem.message : 'Não foi possível preparar o mapa. Tente novamente.');
    } finally {
      setProgress(null);
    }
  }

  async function remove() {
    try {
      await removeOfflinePackage();
      setMapError('');
      setReadyMap(null);
      setSaved(null);
    } catch {
      setError('Não foi possível apagar o pacote neste navegador.');
    }
  }

  return <div className="map-shell guarulhos-map">
    <div className="map-canvas" ref={container} aria-label="Mapa de ruas de Guarulhos e paradas fictícias" data-map-ready={ready} />
    <div className="map-heading">
      <span><MapPin size={17} /> Guarulhos</span>
      <button className="icon-btn" type="button" aria-label="Visão geral de Guarulhos" onClick={() => instance.current?.jumpTo({ center, zoom: 11.2 })}><LocateFixed size={19} /></button>
    </div>
    {mapError && <p className="notice error" role="alert">{mapError}</p>}
    <div className="guarulhos-offline">
      {offline && <strong>Modo offline</strong>}
      <p>Paradas fictícias · somente consulta</p>
      <p role="status">{saved ? `Mapa disponível offline · ${megabytes(saved.bytes)} no dispositivo. Última sincronização: ${new Date(saved.syncedAt).toLocaleString('pt-BR')}.`
        : offline ? 'Nenhum pacote offline preparado.' : `Download estimado: 32 MB, incluindo ${megabytes(pilotBytes)} de cartografia.`}</p>
      {progress !== null && <label>Preparação do mapa <progress max={100} value={progress} /> {progress}%</label>}
      {saved ? <button type="button" className="btn secondary" onClick={remove}>Apagar pacote offline</button>
        : <button type="button" className="btn secondary" disabled={offline || progress !== null || !ready} onClick={prepare}>Preparar mapa offline</button>}
      {error && <p className="notice error" role="alert">{error}</p>}
      {items.length > visible.length && <p>{items.length - visible.length} entrega(s) sem coordenadas verificadas. Consulte a lista.</p>}
    </div>
  </div>;
}
