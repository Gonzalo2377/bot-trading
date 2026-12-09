// Dos efectos de velas cortas que SÍ aparecen en estudios publicados, probados con costes:
//   A. "Momento intradía" (Shen, Urquhart y Wang): si la primera media hora del día (00:00–00:30 UTC) sube,
//      la última media hora (23:30–24:00) tiende a subir también, y al revés. Se opera la última media hora.
//   B. "Horas buenas": en 2023–24 se buscan las horas del día que de media suben más de lo que cuesta operar,
//      y en 2025–hoy (a ciegas) se compra solo en esas horas.
// Decidido antes de mirar resultados. 1.000 € repartidos entre las 12 monedas en cada operación.
//   node src/pruebas_cortas.js
import { config } from '../config.js';
import { loadCandles } from './candles.js';

const SYMS = config.simulator.symbols;
const SPLIT = Date.parse(config.simulator.split + 'T00:00:00Z');
const START = Date.parse(config.simulator.start + 'T00:00:00Z');
const COSTS = { 'sin costes (imposible)': 0, 'órdenes limitadas (0,02 % por lado)': 0.0004, 'realistas (0,14 % por lado)': 0.0028 };
const H = 36e5, M15 = 9e5, DAY = 864e5;
const data = {};
for (const s of SYMS) {
  const c = await loadCandles(s, '15m');
  data[s] = { c, at: new Map(c.map((x) => [x.t, x])) };
}
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const report = (name, rets) => {
  console.log(`\n${name}`);
  for (const [period, f] of [['2023–24', (t) => t >= START && t < SPLIT], ['2025–hoy', (t) => t >= SPLIT]]) {
    const r = rets.filter((x) => f(x.t));
    const days = new Set(r.map((x) => Math.floor(x.t / DAY))).size;
    const line = Object.entries(COSTS).map(([k, c]) => `${k}: ${eur(r.reduce((a, x) => a + (x.r - c) * x.w, 0) * 1000)}`).join(' · ');
    console.log(`  ${period} (${r.length} operaciones, ${(r.length / Math.max(1, days)).toFixed(1)} al día): ${line}`);
  }
};

// A. Momento intradía
const A = [];
for (const s of SYMS) {
  const { at } = data[s];
  for (let d = Math.floor(START / DAY) * DAY; d < Date.now(); d += DAY) {
    const a = at.get(d), b = at.get(d + M15), x = at.get(d + DAY - 2 * M15), y = at.get(d + DAY - M15);
    if (!a || !b || !x || !y) continue;
    const first = b.c / a.o - 1;
    if (first === 0) continue;
    const last = y.c / x.o - 1;
    A.push({ t: d, r: Math.sign(first) * last, w: 1 / SYMS.length });
  }
}
report('A. Momento intradía (primera media hora → última media hora, compra o venta en corto):', A);

// B. Horas buenas (elegidas solo con 2023–24)
const hourly = [];
for (const s of SYMS) {
  const { at } = data[s];
  for (let t = Math.floor(START / H) * H; t < Date.now(); t += H) {
    const o = at.get(t), c = at.get(t + H - M15);
    if (o && c) hourly.push({ t, h: new Date(t).getUTCHours(), r: c.c / o.o - 1 });
  }
}
const mean = Array(24).fill(0), n = Array(24).fill(0);
for (const x of hourly) if (x.t < SPLIT) { mean[x.h] += x.r; n[x.h]++; }
for (let h = 0; h < 24; h++) mean[h] /= n[h] || 1;
console.log('\nSubida media por hora en 2023–24 (hora de España en invierno = UTC+1):');
console.log('  ' + mean.map((m, h) => `${String((h + 1) % 24).padStart(2, '0')}h ${(m * 100).toFixed(3)} %`).join(' · '));
for (const [k, c] of Object.entries(COSTS)) {
  const good = mean.map((m, h) => (m > c ? h : -1)).filter((h) => h >= 0);
  const B = hourly.filter((x) => good.includes(x.h)).map((x) => ({ ...x, w: 1 / SYMS.length }));
  if (!good.length) { console.log(`\nB. Horas buenas con costes ${k}: ninguna hora sube de media más de lo que cuesta operar.`); continue; }
  console.log(`\nB. Horas buenas elegidas para costes ${k}: ${good.map((h) => (h + 1) % 24 + 'h').join(', ')}`);
  const r25 = B.filter((x) => x.t >= SPLIT);
  console.log(`  2025–hoy a ciegas (${r25.length} operaciones): ${eur(r25.reduce((a, x) => a + (x.r - c) * x.w, 0) * 1000)} con esos costes`);
}
