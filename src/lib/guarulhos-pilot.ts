export const pilotPage = '/demo?mapa=guarulhos';
export const pilotArchive = '/guarulhos/20261123.pmtiles';
export const pilotBytes = 28_619_143;
export const pilotCache = 'rota-livre-guarulhos-v1';
export const pilotSnapshot = 'rota-livre:guarulhos:v2:saidas';
export const pilotProfile = 'rota-livre:guarulhos:v2:perfil';
export const pilotOperations = 'rota-livre:guarulhos:v2:simulacao';
export const pilotGuide = '/demo/funcionalidades?mapa=guarulhos';

export function selectsGuarulhos(value: string | string[] | null | undefined) {
  return (Array.isArray(value) ? value[0] : value) === 'guarulhos';
}

export function isGuarulhosPilot() {
  return typeof window !== 'undefined' && window.location.pathname === '/demo'
    && selectsGuarulhos(new URLSearchParams(window.location.search).get('mapa'));
}

export async function guarulhosOnline() {
  if (!navigator.onLine) return false;
  try {
    const response = await fetch(pilotPage, {
      method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export const offlineDepartureMessage = 'Conecte-se à internet para mudar a saída. No modo offline, as entregas ficam disponíveis para consulta.';
