'use client';
import { useContext, useEffect, useRef, useState } from 'react';
import type { Map as LMap } from 'leaflet';
import dynamic from 'next/dynamic';
import { statusLabel, type Delivery } from '@/lib/types';
import { verifiedDeliveryCoordinates } from '@/lib/driver-routes';
import { mapTileSource } from '@/lib/map-config';
import { isDemo } from '@/lib/demo';
import { MapPin, LocateFixed, Layers, AlertCircle } from 'lucide-react';
import { GuarulhosMapMode } from './demo-map-mode';
import 'leaflet/dist/leaflet.css';

const GuarulhosMap = dynamic(() => import('./guarulhos-map'), {
  ssr: false,
  loading: () => <p role="status">Carregando mapa de Guarulhos…</p>,
});

export type DeliveryMapProps = {
  items: Delivery[];
  selected: string | null;
  onSelect: (id: string) => void;
  nextId?: string;
  centerSelected?: boolean;
};

export default function DeliveryMap(props: DeliveryMapProps) {
  return useContext(GuarulhosMapMode) ? <GuarulhosMap {...props} /> : <LeafletMap {...props} />;
}

function LeafletMap({
  items,
  selected,
  onSelect,
  nextId,
  centerSelected = false,
}: DeliveryMapProps) {
  const div = useRef<HTMLDivElement>(null),
    map = useRef<LMap | null>(null);
  const [error, setError] = useState(false),
    [ready, setReady] = useState(false);
  const onSelectRef = useRef(onSelect);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  const visible = items.filter((delivery) => verifiedDeliveryCoordinates(delivery));
  const demo = isDemo();
  const tiles = demo ? undefined : mapTileSource(process.env.NEXT_PUBLIC_MAP_TILES_URL)?.template;
  useEffect(() => {
    let disposed = false;
    let observer: ResizeObserver | undefined;
    import('leaflet')
      .then((L) => {
        if (disposed || !div.current) return;
        const instance = L.map(div.current, {
          zoomControl: true,
          attributionControl: true,
          zoomAnimation: !centerSelected,
        }).setView([-15, -50], 4);
        map.current = instance;
        if (demo)
          L.imageOverlay(
            '/demo-map.svg',
            [
              [-23.575, -46.665],
              [-23.535, -46.615],
            ],
            { attribution: 'Cenário fictício · base ilustrativa local' },
          ).addTo(instance);
        if (tiles) {
          const attribution = document.createElement('span');
          attribution.textContent = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION ?? '';
          L.tileLayer(tiles, {
            attribution: attribution.innerHTML,
            maxZoom: 19,
          })
            .on('tileerror', () => setError(true))
            .addTo(instance);
        }
        observer = new ResizeObserver(() => instance.invalidateSize());
        observer.observe(div.current);
        setReady(true);
      })
      .catch(() => setError(true));
    return () => {
      disposed = true;
      observer?.disconnect();
      map.current?.remove();
      map.current = null;
    };
  }, [tiles, demo, centerSelected]);
  useEffect(() => {
    if (!ready || !map.current) return;
    let disposed = false;
    const markers: import('leaflet').Marker[] = [];
    import('leaflet').then((L) => {
      if (disposed || !map.current) return;
      visible.forEach((d) => {
        const label = document.createElement('span');
        label.classList.add('stop-marker', d.status);
        if (d.id === selected) label.classList.add('selected');
        if (d.id === nextId) label.classList.add('next');
        label.textContent =
          String(d.position) +
          ({ delivered: ' ✓', failed: ' !', rescheduled: ' ↻', pending: '', in_progress: '' }[d.status] ?? '');
        const icon = L.divIcon({
          className: 'stop-marker-wrap',
          html: label,
          iconSize: [38, 46],
          iconAnchor: [19, 42],
        });
        const marker = L.marker([d.lat!, d.lng!], {
          icon,
          keyboard: true,
          zIndexOffset: centerSelected && d.id === selected ? 1000 : 0,
          title: `Parada ${d.position} · ${d.customer} · ${statusLabel[d.status]}`,
          alt: `Parada ${d.position} · ${statusLabel[d.status]}`,
        })
          .addTo(map.current!)
          .on('click', () => onSelectRef.current(d.id));
        const tooltip = document.createElement('span');
        tooltip.textContent = d.customer;
        marker.bindTooltip(tooltip);
        markers.push(marker);
      });
      const focus = centerSelected && visible.find((delivery) => delivery.id === selected);
      if (focus) map.current.setView([focus.lat!, focus.lng!], 15, { animate: false });
      else if (visible.length)
        map.current.fitBounds(
          L.latLngBounds(
            visible.map((d) => [d.lat!, d.lng!] as [number, number]),
          ),
          { padding: [50, 50], maxZoom: 15, animate: !centerSelected },
        );
    });
    return () => {
      disposed = true;
      markers.forEach((m) => m.remove());
    };
    // Cada atualização usa coordenadas já conferidas; não há geocodificação externa.
  }, [items, selected, nextId, ready, centerSelected]); // eslint-disable-line react-hooks/exhaustive-deps
  function fit() {
    import('leaflet').then((L) => {
      if (map.current && visible.length)
        map.current.fitBounds(
          L.latLngBounds(
            visible.map((d) => [d.lat!, d.lng!] as [number, number]),
          ),
          { padding: [50, 50], maxZoom: 15, animate: !centerSelected },
        );
    });
  }
  return (
    <div className="map-shell">
      <div
        className="map-canvas"
        ref={div}
        aria-label={
          demo
            ? 'Mapa ilustrativo da demonstração com locais fictícios'
            : 'Mapa interativo das entregas com coordenadas conferidas'
        }
      />
      <div className="map-heading">
        <span>
          <MapPin size={17} /> Visão das entregas
        </span>
        <button
          className="icon-btn"
          title="Enquadrar todas as entregas"
          aria-label="Enquadrar entregas"
          onClick={fit}
        >
          <LocateFixed size={19} />
        </button>
      </div>
      {(!visible.length || error) && (
        <div className="map-message">
          <span className="map-empty-icon">
            <MapPin size={30} />
          </span>
          <h3>{error ? 'Mapa indisponível' : 'Cada parada no seu lugar'}</h3>
          <p>
            {error
              ? 'Continue pela lista. Sua sequência permanece salva.'
              : 'As entregas aparecem aqui após a conferência de endereço e coordenadas pelo gestor.'}
          </p>
        </div>
      )}
      {!tiles && visible.length > 0 && (
        <div className="map-notice">
          <Layers size={15} />{' '}
          {demo
            ? 'Mapa ilustrativo · locais e coordenadas fictícios'
            : 'Coordenadas reais · base cartográfica não configurada'}
        </div>
      )}
      <div className="map-footer">
        <span>
          <i className="dot teal" /> Próxima entrega
        </span>
        <span>
          <i className="dot navy" /> Pendente
        </span>
        <span>
          <span aria-hidden="true">✓</span> Concluída
        </span>
        <span>
          <span aria-hidden="true">!</span> Ocorrência
        </span>
      </div>
      {items.length > visible.length && (
        <div className="map-unplaced">
          <AlertCircle size={14} /> {items.length - visible.length} entrega(s)
          aguardam coordenadas conferidas e seguem na lista.
        </div>
      )}
    </div>
  );
}
