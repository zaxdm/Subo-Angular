// Lo que usan las páginas «¿Qué micro me lleva a…?» del planificador de la web.
// generar.mjs lo empaqueta con esbuild al compilar: así las páginas dicen lo mismo que el mapa.
export { planJourneys } from '../../src/app/core/journeys';
export { routeFromJson } from '../../src/app/core/models';
export { spotOnLine } from '../../src/app/core/nearby';
export { serviceKey } from '../../src/app/core/directions';
export { fareFor } from '../../src/app/core/fares';
