// Webpack publica o worker versionado junto aos recursos do próprio build.
export const mapWorkerUrl = new URL('maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url).href;
