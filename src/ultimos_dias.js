// ¿Qué habría hecho el bot en los últimos días, con las reglas de ahora y precios reales recién descargados?
//
//   node src/ultimos_dias.js        -> últimos 60 días
//   node src/ultimos_dias.js 120    -> últimos 120 días

import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';

const S = config.simulator;
const DAYS = Number(process.argv[2]) || 60;
const H = TF_MS['1h'];

async function fetch1h(sym) {
  // 3.000 horas (unos 125 días) para que las medias de 200 velas de 4 h estén listas
  const end = Date.now();
  const out = [];
  for (let start = end - 3000 * H - (DAYS * 24 * H); start < end; start += 1000 * H) {
    const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=1000&startTime=${start}`);
    const rows = await r.json();
    for (const k of rows) if (k[6] < end && (!out.length || k[0] > out.at(-1).t)) out.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
  }
  return out;
}

const idx = (sym, candles) => ({ sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) });
const m1h = [];
for (const sym of S.symbols) m1h.push(idx(sym, await fetch1h(sym)));
const m4h = () => m1h.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));

const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const C = S.costs;
const trader = new PaperTrader({ capital: 1000, feePct: C.feePct, slippagePct: C.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: S.killSwitchPct, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
const step = makeStepper({
  markets: m1h, strategy: { ...long, entry: () => null }, trader, brain: null, rules: S.rules, tf: '1h', ctxAt: () => ({}),
  extra: [{ strategy: long, tf: '4h', markets: m4h() }, { strategy: short, tf: '4h', markets: m4h() }],
});
const t0 = Math.min(...m1h.map((m) => m.candles[0].t));
const tEnd = Math.min(...m1h.map((m) => m.candles.at(-1).t));
const from = tEnd - DAYS * 24 * H;
for (let t = t0; t <= tEnd; t += H) step(t, t >= from);

const day = (t) => new Date(t).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' });
const hh = (t) => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(2).replace('.', ',') + ' €';
console.log(`Últimos ${DAYS} días (${day(from)} → ${day(tEnd)}), 1.000 € ficticios, comisiones reales:\n`);
const tr = [...trader.trades].reverse();
for (const x of tr) console.log(`  ${day(x.entryTime)} ${hh(x.entryTime)} ${x.side === 'short' ? 'VENDE en corto' : 'COMPRA'} ${x.sym.replace('USDT', '').padEnd(5)} → cierra ${day(x.exitTime)} (${x.reason}) ${eur(x.pnl)}`);
for (const p of trader.positions.values()) console.log(`  ${day(p.t)} ${hh(p.t)} ${p.side === 'short' ? 'VENDE en corto' : 'COMPRA'} ${p.sym.replace('USDT', '').padEnd(5)} → sigue abierta`);
if (!tr.length && !trader.positions.size) console.log('  Ninguna operación.');
console.log(`\nResultado: 1.000 € → ${trader.equity().toFixed(2).replace('.', ',')} € · ${tr.length} cerradas, ${trader.positions.size} abiertas`);
const last = tr.at(-1) || [...trader.positions.values()].at(-1);
// Por semanas
const weeks = {};
for (const x of [...tr, ...trader.positions.values()]) { const w = Math.floor(((x.entryTime ?? x.t) - from) / (7 * 24 * H)); weeks[w] = (weeks[w] || 0) + 1; }
console.log('Operaciones por semana (de la más antigua a la última): ' + Array.from({ length: Math.ceil(DAYS / 7) }, (_, w) => weeks[w] || 0).join(' · '));
