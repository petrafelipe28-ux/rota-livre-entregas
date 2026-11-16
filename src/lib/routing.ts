/** Contrato reservado para um provedor futuro, aprovado pelo responsável.
 * Sem implementação padrão: nunca gera sugestão, distância ou duração fictícia.
 * Coordenadas só podem sair do sistema após aprovação do fornecedor/privacidade.
 */
export interface RoutingStop {
  id: string;
  lat: number;
  lng: number;
}
export interface CalculatedRoute {
  orderedIds: string[];
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][];
  provider: string;
  calculatedAt: string;
}
export interface RoutingProvider {
  suggest(stops: RoutingStop[], signal?: AbortSignal): Promise<CalculatedRoute>;
}
export function validateSuggestion(
  stops: RoutingStop[],
  result: CalculatedRoute,
) {
  const ids = new Set(result.orderedIds);
  if (
    ids.size !== stops.length ||
    result.orderedIds.length !== stops.length ||
    stops.some((s) => !ids.has(s.id))
  )
    throw new Error('O provedor retornou uma sequência incompleta.');
  if (
    !Number.isFinite(result.distanceMeters) ||
    result.distanceMeters < 0 ||
    !Number.isFinite(result.durationSeconds) ||
    result.durationSeconds < 0 ||
    !result.provider ||
    !Number.isFinite(Date.parse(result.calculatedAt))
  )
    throw new Error('Cálculo de rota inválido.');
  return result;
}
