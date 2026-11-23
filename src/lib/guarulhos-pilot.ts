export const pilotPage = '/demo?mapa=guarulhos';
export const pilotArchive = '/guarulhos/20261123.pmtiles';
export const pilotBytes = 28_619_143;
export const pilotCache = 'rota-livre-guarulhos-v1';
export const pilotSnapshot = 'rota-livre:guarulhos:v1:saidas';

export function isGuarulhosPilot() {
  return typeof window !== 'undefined' && window.location.pathname === '/demo'
    && new URLSearchParams(window.location.search).get('mapa') === 'guarulhos';
}
