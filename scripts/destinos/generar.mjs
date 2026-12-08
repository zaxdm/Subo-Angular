// Páginas «¿Qué micro me lleva a…?»: una por destino de lugares.json, en HTML fijo para
// que Google las lea sin ejecutar la web. Se generan al compilar (npm run build), después
// de `ng build`, dentro de dist/: /como-llegar/, /como-llegar/<lugar>/, sitemap.xml y robots.txt.
//
// Las líneas y los viajes salen del planificador de la web (el mismo del mapa) con las
// rutas que da el servidor en ese momento. Si el servidor no responde, se usa la última
// copia guardada en rutas.json; si tampoco hay, la compilación sigue sin estas páginas.
//
// Probar en local: npm run build y abrir dist/subo-web/browser/como-llegar/mall-plaza/index.html

import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] ?? join(HERE, '../../dist/subo-web/browser');
const SITE = 'https://subo-fvz.onrender.com';
const SERVER = 'https://ibgbrgeesrtrytmtygtz.supabase.co/functions/v1/server';
const SNAPSHOT = join(HERE, 'rutas.json');

/**
 * Una línea «pasa cerca» si su recorrido queda a esta distancia del lugar, o menos. Si así
 * salen muy pocas (lugares donde los micros no entran, como la Plaza de Armas o Chan Chan),
 * se mira a lo que se camina como mucho para tomar un micro en el planificador.
 */
const NEAR_METERS = 450;
const FAR_METERS = 900;
const FEW_LINES = 3;
const MAX_LINES = 14;
/** Desde un origen más cerca que esto, se va a pie: no se enseña ese viaje. */
const MIN_TRIP_METERS = 1200;

const { lugares, origenes } = JSON.parse(readFileSync(join(HERE, 'lugares.json'), 'utf8'));

main().catch((error) => {
  // Estas páginas son un extra: un fallo aquí no puede tumbar la publicación de la web.
  console.warn(`[destinos] No se generaron las páginas: ${error?.message ?? error}`);
});

async function main() {
  if (!existsSync(OUT)) throw new Error(`no existe ${OUT} (¿falta ng build?)`);
  const plan = await loadPlanner();
  const json = await loadRoutes();
  const routes = json.routes.map(plan.routeFromJson).filter((route) => route.status === 'APPROVED');
  if (routes.length === 0) throw new Error('el servidor no dio ninguna ruta');

  const pages = lugares.map((lugar) => describe(lugar, routes, plan));
  const today = new Date().toISOString().slice(0, 10);
  for (const page of pages) write(`como-llegar/${page.lugar.slug}/index.html`, placePage(page, pages, today));
  write('como-llegar/index.html', hubPage(pages));
  write('sitemap.xml', sitemap(pages, today));
  write(
    'robots.txt',
    `User-agent: *\nAllow: /\nDisallow: /panel\nDisallow: /perfil\nDisallow: /pagar\n\nSitemap: ${SITE}/sitemap.xml\n`,
  );
  console.log(`[destinos] ${pages.length} páginas con ${routes.length} rutas (${json.origen}).`);
}

/** Empaqueta el planificador de la web para poder usarlo aquí. */
async function loadPlanner() {
  const file = join(tmpdir(), `subo-planificador-${process.pid}.cjs`);
  await build({
    entryPoints: [join(HERE, 'planificador.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: file,
    logLevel: 'silent',
  });
  const planner = createRequire(import.meta.url)(file);
  rmSync(file, { force: true });
  return planner;
}

async function loadRoutes() {
  try {
    const response = await fetch(`${SERVER}/api/routes?forceFunctionRegion=ca-central-1`, {
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (!Array.isArray(json.routes) || json.routes.length === 0) throw new Error('lista vacía');
    writeFileSync(SNAPSHOT, JSON.stringify({ routes: json.routes }));
    return { routes: json.routes, origen: 'servidor' };
  } catch (error) {
    if (!existsSync(SNAPSHOT)) throw new Error(`sin servidor (${error.message}) y sin copia guardada`);
    console.warn(`[destinos] Servidor sin respuesta (${error.message}): uso la copia guardada.`);
    return { routes: JSON.parse(readFileSync(SNAPSHOT, 'utf8')).routes, origen: 'copia guardada' };
  }
}

/** Lo que dice la página de un lugar: las líneas que pasan cerca y cómo llegar desde los orígenes. */
function describe(lugar, routes, plan) {
  const point = { latitude: lugar.lat, longitude: lugar.lng };
  let radius = NEAR_METERS;
  let lines = linesNear(point, routes, plan, radius);
  if (lines.length < FEW_LINES) lines = linesNear(point, routes, plan, (radius = FAR_METERS));

  const trips = [];
  for (const slug of origenes) {
    const from = lugares.find((other) => other.slug === slug);
    if (from === undefined || from.slug === lugar.slug) continue;
    const start = { latitude: from.lat, longitude: from.lng };
    if (meters(start, point) < MIN_TRIP_METERS) continue;
    const best = plan.planJourneys(start, point, routes)[0];
    if (best !== undefined) trips.push({ from, journey: best });
  }
  return { lugar, lines, radius, trips, plan };
}

function linesNear(point, routes, plan, radius) {
  const byService = new Map();
  for (const route of routes) {
    const line = route.path.length >= 2 ? route.path : route.stops;
    if (line.length < 2) continue;
    const meters = plan.spotOnLine(point, line).meters;
    if (meters > radius) continue;
    const key = plan.serviceKey(route);
    const seen = byService.get(key);
    if (seen === undefined || meters < seen.meters)
      byService.set(key, { route, meters, stop: nearestStop(point, route) });
  }
  return [...byService.values()].sort((a, b) => a.meters - b.meters).slice(0, MAX_LINES);
}

function nearestStop(point, route) {
  let best = null;
  for (const stop of route.stops) {
    const d = meters(point, stop);
    if (stop.name.trim() !== '' && (best === null || d < best.meters)) best = { name: stopName(stop.name), meters: d };
  }
  return best;
}

function meters(a, b) {
  const rad = Math.PI / 180;
  const x = (b.longitude - a.longitude) * rad * Math.cos(((a.latitude + b.latitude) / 2) * rad);
  const y = (b.latitude - a.latitude) * rad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

// --- HTML ---

const esc = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const soles = (amount) => `S/ ${Number(amount).toFixed(2)}`;
/** El nombre de la línea, tal como lo enseña el mapa: «Nuevos Girasoles B (C-01)». */
const lineName = (route) => route.name.trim() || `${route.vehicleName} ${route.letter}`.trim();
/** Un paradero para leerlo, como en la app: sin «Salida:», «Llegada:» ni el número de los repetidos. */
const stopName = (name) =>
  name
    .trim()
    .replace(/^(Salida|Llegada): /, '')
    .replace(/ \(\d+\)$/, '');
const roundTo = (value, step) => Math.max(step, Math.round(value / step) * step);
const mapLink = (lugar) => `/mapa?ir=${encodeURIComponent(lugar.corto)}&lat=${lugar.lat}&lng=${lugar.lng}`;

function tripText({ journey }) {
  return journey.legs
    .map((leg) => {
      if (leg.kind === 'walk') return `Camina unos ${roundTo(leg.meters, 50)} m`;
      return `Toma el ${lineName(leg.route)} en ${stopName(leg.from.name)} y bájate en ${stopName(leg.to.name)}`;
    })
    .join('. ');
}

function placePage({ lugar, lines, radius, trips, plan }, pages, today) {
  const title = `¿Qué micro me lleva a ${lugar.corto}? · Subo Trujillo`;
  const names = lines.slice(0, 5).map(({ route }) => lineName(route));
  const description =
    lines.length > 0
      ? `${lines.length} líneas de micro pasan cerca de ${lugar.corto} en Trujillo: ${names.join(', ')}… Dónde subir, dónde bajar y cuánto cuesta el pasaje.`
      : `Cómo llegar en micro a ${lugar.corto} en Trujillo: qué línea tomar, dónde subir, dónde bajar y cuánto cuesta.`;
  const url = `${SITE}/como-llegar/${lugar.slug}/`;
  const answer =
    lines.length > 0
      ? `Pasan cerca de ${lugar.corto}: ${lines.map(({ route }) => lineName(route)).join(', ')}.`
      : `Ninguna línea de Subo pasa justo al lado; en el mapa de Subo se ven las que más se acercan.`;
  const faq = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: `¿Qué micro me lleva a ${lugar.corto}?`,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      },
      ...trips.map((trip) => ({
        '@type': 'Question',
        name: `¿Cómo llego de ${trip.from.corto} a ${lugar.corto} en micro?`,
        acceptedAnswer: {
          '@type': 'Answer',
          text: `${tripText(trip)}. Unos ${Math.round(trip.journey.totalMinutes)} minutos.`,
        },
      })),
    ],
  };

  const tripsHtml = trips
    .map((trip) => {
      const fare = trip.journey.rides.reduce((sum, ride) => sum + ride.route.fare, 0);
      const steps = trip.journey.legs
        .map((leg) =>
          leg.kind === 'walk'
            ? `<li class="walk">Camina unos ${roundTo(leg.meters, 50)} m</li>`
            : `<li class="ride"><span class="badge">${esc(leg.route.letter)}</span><div>Toma el <strong>${esc(lineName(leg.route))}</strong><br>Sube en <strong>${esc(stopName(leg.from.name))}</strong> y bájate en <strong>${esc(stopName(leg.to.name))}</strong></div></li>`,
        )
        .join('');
      return `<article class="card trip"><h3>Desde ${esc(trip.from.nombre)}</h3><p class="muted">Unos ${Math.round(trip.journey.totalMinutes)} min · ${trip.journey.rides.length === 1 ? 'un micro' : `${trip.journey.rides.length} micros`} · pasaje ${soles(fare)}</p><ol>${steps}</ol></article>`;
    })
    .join('');

  const linesHtml = lines
    .map(({ route, meters: m, stop }) => {
      const university = plan.fareFor(route, 'university');
      const details = [
        `Pasaje ${soles(route.fare)} · universitario ${soles(university)}`,
        route.schedule.trim() !== '' ? `Horario: ${esc(route.schedule.trim())}` : '',
        route.frequencyMinutes ? `Pasa cada ${route.frequencyMinutes} min aprox.` : '',
      ].filter(Boolean);
      const where =
        stop !== null && stop.meters < Math.max(350, m + 200)
          ? `Bájate en <strong>${esc(stop.name)}</strong>`
          : `Su recorrido pasa a unos ${roundTo(m, 50)} m`;
      const link = route.id ? `<a class="more" href="/ruta/${encodeURIComponent(route.id)}">Ver recorrido</a>` : '';
      const photo = route.imageUrl
        ? `<img src="${esc(route.imageUrl)}" alt="${esc(lineName(route))}" loading="lazy" width="96" height="72">`
        : `<span class="badge big">${esc(route.letter)}</span>`;
      return `<li class="card line">${photo}<div><h3>${esc(lineName(route))}</h3><p>${where}. Va de ${esc(stopName(route.origin))} a ${esc(stopName(route.destination))}.</p><p class="muted">${details.join(' · ')}</p>${link}</div></li>`;
    })
    .join('');

  const others = pages
    .filter((page) => page.lugar.slug !== lugar.slug)
    .map((page) => `<a href="/como-llegar/${page.lugar.slug}/">${esc(page.lugar.corto)}</a>`)
    .join('');

  const body = `
<p class="kicker">Micros de Trujillo</p>
<h1>¿Qué micro me lleva a ${esc(lugar.corto)}?</h1>
<p class="lead">${esc(capitalize(lugar.que))}. ${
    lines.length > 0
      ? `<strong>${lines.length} ${lines.length === 1 ? 'línea pasa' : 'líneas pasan'}</strong> a menos de ${radius} m.`
      : 'Ninguna línea pasa justo al lado: abre el mapa para ver las que más se acercan.'
  }</p>
<p><a class="btn" href="${esc(mapLink(lugar))}">Ver cómo llegar desde donde estás</a></p>
${trips.length > 0 ? `<h2>Cómo llegar</h2><div class="trips">${tripsHtml}</div>` : ''}
${lines.length > 0 ? `<h2>Líneas que pasan cerca de ${esc(lugar.corto)}</h2><ul class="lines">${linesHtml}</ul>` : ''}
<aside class="card app"><strong>¿No quieres pasarte de tu paradero?</strong><p>La app de Subo te avisa cuando estás por llegar a ${esc(lugar.corto)}, y te dice qué micro tomar desde donde estás.</p><a class="btn" href="/descargar">Descargar Subo gratis</a></aside>
<h2>Otros destinos</h2>
<nav class="others">${others}</nav>
<p class="note">Los recorridos y pasajes son una guía aproximada que mantiene el equipo de Subo; no es información oficial. Actualizado el ${esc(formatDate(today))}.</p>`;
  return layout({ title, description, url, body, jsonLd: faq, crumb: lugar.corto });
}

function hubPage(pages) {
  const title = '¿Qué micro me lleva? Cómo llegar en micro en Trujillo · Subo';
  const description =
    'Qué micro tomar en Trujillo para llegar a universidades, hospitales, centros comerciales, Huanchaco y Chan Chan: líneas, paraderos y pasaje.';
  const items = pages
    .map(
      ({ lugar, lines }) =>
        `<li><a class="card place" href="/como-llegar/${lugar.slug}/"><strong>${esc(lugar.corto)}</strong><span class="muted">${lines.length} ${lines.length === 1 ? 'línea' : 'líneas'} cerca</span></a></li>`,
    )
    .join('');
  const body = `
<p class="kicker">Micros de Trujillo</p>
<h1>¿Qué micro me lleva?</h1>
<p class="lead">Elige a dónde vas y te decimos qué líneas pasan cerca, dónde subir, dónde bajar y cuánto cuesta el pasaje.</p>
<ul class="places">${items}</ul>
<p><a class="btn" href="/mapa">Buscar otro lugar en el mapa</a></p>`;
  return layout({ title, description, url: `${SITE}/como-llegar/`, body, jsonLd: null, crumb: null });
}

function layout({ title, description, url, body, jsonLd, crumb }) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Subo">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${SITE}/icons/Icon-512.png">
<meta name="theme-color" content="#FFC629">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="manifest" href="/manifest.json">
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<style>${CSS}</style>
</head>
<body>
<header><a class="brand" href="/"><img src="/icons/Icon-192.png" alt="" width="32" height="32">Subo</a><nav><a href="/como-llegar/">Destinos</a><a href="/mapa">Mapa</a><a href="/descargar">App</a></nav></header>
<main>
${crumb ? `<p class="crumb"><a href="/como-llegar/">Destinos</a> › ${esc(crumb)}</p>` : ''}
${body}
</main>
<footer>© ${new Date().getFullYear()} Subo · Hecho en Trujillo, Perú · <a href="/privacidad">Privacidad</a> · <a href="/terminos">Términos</a></footer>
</body>
</html>
`;
}

function sitemap(pages, today) {
  const urls = [
    '/',
    '/mapa',
    '/descargar',
    '/contacto',
    '/como-llegar/',
    ...pages.map((p) => `/como-llegar/${p.lugar.slug}/`),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((path) => `  <url><loc>${SITE}${path}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`;
}

function write(path, content) {
  const file = join(OUT, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function formatDate(iso) {
  const months = [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'setiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ];
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} de ${months[m - 1]} de ${y}`;
}

const CSS = `
@font-face{font-family:Roboto;src:url(/fonts/Roboto-Regular.ttf);font-weight:400;font-display:swap}
@font-face{font-family:Roboto;src:url(/fonts/Roboto-Bold.ttf);font-weight:700;font-display:swap}
@font-face{font-family:Roboto;src:url(/fonts/Roboto-Black.ttf);font-weight:900;font-display:swap}
:root{--accent:#FFC629;--soft:#FFF3CC;--ink:#1D1B16;--body:#4A463D;--muted:#7A7466;--paper:#FBF8EE;--card:#fff;--line:#ECE6D6}
@media (prefers-color-scheme:dark){:root{--soft:#3A3220;--ink:#F4F1E8;--body:#D6D1C4;--muted:#A39D8E;--paper:#16150F;--card:#221F17;--line:#35302A}}
*{box-sizing:border-box;margin:0}
body{font-family:Roboto,system-ui,sans-serif;background:var(--paper);color:var(--ink);line-height:1.5}
a{color:inherit}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;border-bottom:1px solid var(--line)}
header nav{display:flex;gap:18px;font-size:15px}
header nav a{text-decoration:none;color:var(--body)}
.brand{display:flex;align-items:center;gap:10px;font-weight:900;font-size:20px;text-decoration:none}
.brand img{border-radius:9px}
main{max-width:860px;margin:0 auto;padding:28px 20px 48px}
.crumb{font-size:14px;color:var(--muted);margin-bottom:18px}
.kicker{font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
h1{font-size:clamp(30px,6vw,46px);font-weight:900;letter-spacing:-.5px;line-height:1.1;margin:6px 0 14px}
h2{font-size:22px;font-weight:900;margin:40px 0 14px}
h3{font-size:17px;font-weight:700}
.lead{font-size:18px;color:var(--body);margin-bottom:20px;max-width:640px}
.muted{color:var(--muted);font-weight:400}
.btn{display:inline-block;padding:12px 20px;border-radius:999px;background:var(--accent);color:#1D1B16;font-weight:700;text-decoration:none}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px}
.trips{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}
.trip{padding:18px}
.trip p{font-size:14px;margin:2px 0 12px}
.trip ol{list-style:none;padding:0;display:grid;gap:10px;font-size:15px}
.trip li.walk{color:var(--muted);padding-left:40px}
.trip li.ride{display:flex;gap:10px;align-items:flex-start}
.badge{flex:none;display:grid;place-items:center;min-width:30px;height:30px;padding:0 6px;border-radius:9px;background:var(--accent);color:#1D1B16;font-weight:900;font-size:14px}
.badge.big{min-width:72px;height:72px;border-radius:12px;font-size:26px}
.lines{list-style:none;padding:0;display:grid;gap:12px}
.line{display:flex;gap:16px;padding:14px}
.line img{flex:none;width:96px;height:72px;object-fit:cover;border-radius:12px;background:var(--soft)}
.line p{font-size:15px;color:var(--body);margin-top:3px}
.line p.muted{font-size:14px}
.more{display:inline-block;margin-top:6px;font-size:14px;font-weight:700}
.app{margin-top:40px;padding:22px;background:var(--soft);border:0}
.app p{margin:6px 0 14px;color:var(--body)}
.others{display:flex;flex-wrap:wrap;gap:8px}
.others a{padding:7px 14px;border:1px solid var(--line);border-radius:999px;text-decoration:none;font-size:14px;background:var(--card)}
.places{list-style:none;padding:0;display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));margin-bottom:28px}
.place{display:flex;flex-direction:column;gap:2px;padding:16px;text-decoration:none;font-size:17px}
.place span{font-size:14px}
.note{margin-top:36px;font-size:13px;color:var(--muted)}
footer{padding:20px;text-align:center;font-size:13px;color:var(--muted);border-top:1px solid var(--line)}
@media (max-width:560px){header nav{gap:12px;font-size:14px}.line{gap:12px}.line img,.badge.big{width:64px;min-width:64px;height:52px}}
`;
