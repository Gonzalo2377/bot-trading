// ¿Ayuda mirar quién empuja: compradores o vendedores?
// Binance da, en cada vela, cuánto volumen fue de COMPRAS AGRESIVAS (alguien que compra al precio que hay, "taker").
// Flujo comprador = compras agresivas / volumen total. 0,5 = equilibrado; 0,6 = empujan los compradores.
//
// Reglas decididas ANTES de mirar resultados (velas de 4 h, las 12 criptos de ahora):
//  A. ¿Las operaciones del bot salen mejor cuando la vela de la señal tiene flujo a favor?
//     (tercios: flujo bajo / medio / alto, cortes calculados con 2023–24)
//  B. Filtro: comprar solo con flujo > 0,5 y vender en corto solo con flujo < 0,5.
//  C. Filtro con el último día (6 velas de 4 h) en vez de una sola vela.
// Se adopta solo si mejora 2023–24 Y 2025–hoy sin más caída.
//   node src/flujo.js
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, ROOT } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import path from 'node:path';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'], H4 = TF_MS['4h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];

// Descarga (o reutiliza) el flujo comprador de cada vela de 4 h
const FILE = path.join(ROOT, 'data', 'flujo_4h.json');
let flowRaw = {};
try { flowRaw = JSON.parse(await fs.readFile(FILE, 'utf8')); } catch {}
for (const sym of S.symbols) {
  const have = flowRaw[sym] || [];
  let start = have.length ? have.at(-1)[0] + H4 : D('2022-12-01');
  while (start < Date.now() - H4) {
    const rows = await (await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=4h&limit=1000&startTime=${start}`)).json();
    for (const k of rows) if (k[6] < Date.now()) have.push([k[0], +k[5] > 0 ? +k[9] / +k[5] : 0.5]);
    if (rows.length < 1000) break;
    start = rows.at(-1)[0] + H4;
  }
  flowRaw[sym] = have;
}
await fs.writeFile(FILE, JSON.stringify(flowRaw));
const flow = Object.fromEntries(Object.entries(flowRaw).map(([s, a]) => [s, new Map(a)]));
const flowDay = (sym, t) => { let x = 0, n = 0; for (let k = 0; k < 6; k++) { const v = flow[sym]?.get(t - k * H4); if (v != null) { x += v; n++; } } return n ? x / n : null; };

const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const { markets } = await loadUniverse(S.symbols, '1h', S.start);
const SYM_OF = new WeakMap(); // velas de 4 h -> moneda (la estrategia no sabe qué moneda mira)
const m4 = () => markets.map((m) => { const c = resample(m.candles, '1h', '4h'); SYM_OF.set(c, m.sym); return idx(m.sym, c); });
const long0 = make(S.strategy.family, S.strategy.params);
const short0 = makeShort(S.short.strategy.family, S.short.strategy.params);
const gate = (st, ok) => ({ ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); if (!s) return null; const sym = SYM_OF.get(c); return ok(s.side || 'long', sym, c[i].t) ? s : null; } });

function run(filter, [, from, to]) {
  const L = filter ? gate(long0, filter) : long0, Sh = filter ? gate(short0, filter) : short0;
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: L, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets: markets.map((m) => ({ ...m })), strategy: { ...L, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: L, tf: '4h', markets: m4() }, { strategy: Sh, tf: '4h', markets: m4() }] });
  const end = Math.min(to, ...markets.map((m) => m.candles.at(-1).t));
  let pk = 0, dd = 0;
  for (let t = D(S.start); t <= end; t += H) {
    step(t, t >= from);
    if (t >= from && (t + H) % DAY === 0) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
  }
  return { trader, dd };
}

// A. Operaciones del bot según el flujo de su vela de señal
const base = PERIODS.map((p) => run(null, p));
const sigFlow = (x) => flow[x.sym]?.get(x.entryTime - H4); // la señal es la vela de 4 h anterior a la entrada
const inFavor = (x) => { const f = sigFlow(x); return f == null ? null : x.side === 'short' ? 1 - f : f; }; // flujo a favor de la operación
const train = base[0].trader.trades.map(inFavor).filter((v) => v != null).sort((a, b) => a - b);
const q1 = train[Math.floor(train.length / 3)], q2 = train[Math.floor((2 * train.length) / 3)];
console.log(`Flujo a favor de la operación en la vela de la señal (tercios: hasta ${q1.toFixed(3)} | hasta ${q2.toFixed(3)} | más):`);
for (const [k, [name]] of PERIODS.entries()) {
  const T = base[k].trader.trades.filter((x) => inFavor(x) != null);
  const b = [[], [], []];
  for (const x of T) b[inFavor(x) <= q1 ? 0 : inFavor(x) <= q2 ? 1 : 2].push(x);
  console.log(`  ${name}: ` + ['bajo', 'medio', 'alto'].map((nm, j) => `${nm}: ${b[j].length} ops, ${(b[j].reduce((a, x) => a + x.r, 0) / (b[j].length || 1)).toFixed(2).replace('.', ',')} R de media, aciertan ${Math.round((b[j].filter((x) => x.pnl > 0).length / (b[j].length || 1)) * 100)} %`).join('  |  '));
}

// B y C. Filtros
console.log('\nFiltros (cartera completa, 1.000 €, comisiones realistas):');
const show = (name, filter) => {
  const rs = filter ? PERIODS.map((p) => run(filter, p)) : base;
  console.log(`  ${name.padEnd(46)} ` + rs.map((r, k) => `${PERIODS[k][0]}: ${Math.round(r.trader.equity())} € (caída ${Math.round(r.dd * 100)} %, ${r.trader.trades.length} ops)`).join('   '));
};
show('Sin filtro (lo de ahora)', null);
show('B. Flujo de la vela a favor (> / < 0,5)', (side, sym, t) => { const f = flow[sym]?.get(t); return f == null || (side === 'short' ? f < 0.5 : f > 0.5); });
show('C. Flujo del último día a favor (> / < 0,5)', (side, sym, t) => { const f = flowDay(sym, t); return f == null || (side === 'short' ? f < 0.5 : f > 0.5); });
