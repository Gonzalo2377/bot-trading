// La barra de agresividad (niveles 1 a 10) y si tiene sentido moverla según cómo está el mercado.
// Reglas decididas ANTES de mirar resultados:
//  1. Nivel = riesgo por operación: nivel 5 = 0,5 % (lo de siempre), nivel 10 = 1 %. Se mira ganancia y peor caída.
//  2. Ocho formas de moverla sola: riesgo x1,5 cuando el mercado "acompaña" y x0,5 cuando no. Cada una se compara con un riesgo
//     FIJO igual a su media (si no, arriesgar más siempre parecería mejor en los años buenos).
//  - Una forma aprueba si gana más que ese riesgo fijo en 2022–24 y en 2025–hoy, con las dos listas, y sin caer más.
//   node src/regla_btc.js      (antes, para descargar las velas)
//   node src/agresividad.js
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, loadCandles, dataFile } from './candles.js';
import { make } from './intradia.js';
import { ema } from './indicators.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'], H4 = TF_MS['4h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2022', D('2022-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const LISTS = [['Las 12 de ahora', S.symbols], ['Las 12 más negociadas de 2022', ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')]];
const START = D('2021-09-01');

// Velas de 1 h desde septiembre de 2021 hasta ahora (se guardan en data/<moneda>_1hlargo.csv y se van completando)
async function longCandles(sym) {
  let have = [];
  try { have = await loadCandles(sym, '1hlargo'); } catch {}
  let from = have.length ? have.at(-1).t + H : START;
  while (from < Date.now() - H) {
    const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=1000&startTime=${from}`);
    if (!res.ok) throw new Error(`${sym}: Binance responde ${res.status}`);
    const rows = await res.json();
    for (const k of rows) if (k[6] < Date.now()) have.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
    if (rows.length < 1000) break;
    from = rows.at(-1)[0] + H;
  }
  await fs.writeFile(dataFile(sym, '1hlargo'), 'time,open,high,low,close,volume\n' + have.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v].join(',')).join('\n') + '\n');
  return have;
}
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const C1 = {}, C4 = {};
for (const s of new Set(LISTS.flatMap(([, l]) => l))) { C1[s] = await longCandles(s); C4[s] = resample(C1[s], '1h', '4h'); }
const gaps = Object.entries(C1).filter(([, c]) => c[0].t > START + 7 * DAY || c.at(-1).t < Date.now() - DAY);
if (gaps.length) console.log('AVISO, datos incompletos: ' + gaps.map(([s]) => s).join(', '));

const ctxAt = contextLookup(await loadContext());

const b1d = [];
for (let from = D('2020-06-01'); ; ) { const rows = await (await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=1000&startTime=${from}`)).json(); for (const k of rows) if (k[6] < Date.now()) b1d.push({ t: k[0], c: +k[4] }); if (rows.length < 1000) break; from = rows.at(-1)[0] + DAY; }
const bi = new Map(b1d.map((x, i) => [x.t, i]));
const c = b1d.map((x) => x.c), ret = c.map((x, i) => (i ? Math.log(x / c[i - 1]) : 0));
const bEma = ema(c, 200);
const sd = (a) => Math.sqrt(a.reduce((x, y) => x + y * y, 0) / a.length);
const vol30 = c.map((_, i) => (i < 31 ? null : sd(ret.slice(i - 29, i + 1))));
const er30 = c.map((_, i) => (i < 31 ? null : Math.abs(Math.log(c[i] / c[i - 30])) / ret.slice(i - 29, i + 1).reduce((x, y) => x + Math.abs(y), 0)));
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s[s.length >> 1]; };
const yearMed = (arr, i) => med(arr.slice(Math.max(0, i - 365), i + 1));
const lastDay = (t) => bi.get(Math.floor(t / DAY) * DAY - DAY); // último día de Bitcoin ya cerrado en el momento t
const up = {}; // parte de monedas sobre su media de 200 (velas de 4 h)
for (const [k, [, list]] of LISTS.entries()) { const e = list.map((s) => ({ e: ema(C4[s].map((x) => x.c), 200), m: new Map(C4[s].map((x, i) => [x.t, i])), c: C4[s] })); up[k] = (t) => { let a = 0, n = 0; for (const x of e) { const i = x.m.get(t - H4); if (i >= 200) { n++; if (x.c[i].c > x.e[i]) a++; } } return n ? a / n : 0.5; }; }
const hl = (ok) => (ok == null ? 1 : ok ? 1.5 : 0.5);
// (lado, momento, cuenta, lista) -> multiplicador del riesgo
const RULES8 = {
  'Más con Bitcoin a favor (compras si sube, cortos si baja)': (s, t) => { const i = lastDay(t); return hl(i < 200 ? null : (c[i] > bEma[i]) === (s === 'long')); },
  'Más si el mercado está tranquilo (Bitcoin se mueve poco)': (s, t) => { const i = lastDay(t); return hl(vol30[i] < yearMed(vol30, i)); },
  'Más si está movido (Bitcoin se mueve mucho)': (s, t) => { const i = lastDay(t); return hl(vol30[i] >= yearMed(vol30, i)); },
  'Más si hay tendencia clara (Bitcoin va en línea recta)': (s, t) => { const i = lastDay(t); return hl(er30[i] > yearMed(er30, i)); },
  'Más si la mayoría de monedas acompañan': (s, t, tr, k) => hl((up[k](t) > 0.5) === (s === 'long')),
  'Más con miedo, menos con codicia': (s, t) => { const f = ctxAt(t).fng; return f == null ? 1 : hl(f < 50); },
  'Más si el bot viene ganando (sobre su media de 30 días)': (s, t, tr) => (tr._eq.length < 720 ? 1 : hl(tr.equity() > tr._eq.slice(-720).reduce((x, y) => x + y, 0) / 720)),
  'Más si el bot viene perdiendo (bajo su media de 30 días)': (s, t, tr) => (tr._eq.length < 720 ? 1 : hl(tr.equity() < tr._eq.slice(-720).reduce((x, y) => x + y, 0) / 720)),
};
const long0 = make(S.strategy.family, S.strategy.params), short0 = makeShort(S.short.strategy.family, S.short.strategy.params);
function run(k, riskPct, [, from, to], rule) {
  const list = LISTS[k][1]; let trader; const mults = [];
  const wrap = (st, side) => (rule ? { ...st, entry: (i, d, cs) => { const s = st.entry(i, d, cs); if (!s) return null; const t = cs[i].t + H4; return { ...s, _t: t, riskMult: t < from ? 1 : rule(side, t, trader, k) }; } } : st);
  trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long0, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  trader._eq = [];
  const open = trader.open.bind(trader); trader.open = (sym, p, t, sig) => { mults.push(sig.riskMult ?? 1); return open(sym, p, t, sig); };
  const m4 = () => list.map((s) => idx(s, C4[s])), markets = list.map((s) => idx(s, C1[s]));
  const step = makeStepper({ markets, strategy: { ...long0, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: wrap(long0, 'long'), tf: '4h', markets: m4() }, { strategy: wrap(short0, 'short'), tf: '4h', markets: m4() }] });
  const end = Math.min(to - H, ...markets.map((x) => x.candles.at(-1).t));
  let pk = 1000, dd = 0;
  for (let t = START; t <= end; t += H) { step(t, t >= from); if (t >= from) { const e = trader.equity(); trader._eq.push(e); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); } }
  return { eq: trader.equity(), dd, mult: mults.reduce((x, y) => x + y, 0) / (mults.length || 1) };
}
const cell = (r) => `${String(Math.round(r.eq)).padStart(5)} € (${String(Math.round(r.dd * 100)).padStart(2)} %)${r.dd > S.killSwitchPct ? '!' : ' '}`;
console.log('1. NIVELES FIJOS (dinero final empezando con 1.000 € en cada periodo, y peor caída; ! = habría saltado el freno del 30 %)');
for (const [k, [lname]] of LISTS.entries()) {
  console.log('  ' + lname + ': ' + PERIODS.map((p) => p[0]).join(' | '));
  for (let n = 1; n <= 10; n++) console.log(`    nivel ${String(n).padStart(2)}: ` + PERIODS.map((p) => cell(run(k, n / 1000, p))).join('  '));
}
console.log('\n2. AGRESIVIDAD SEGÚN EL MERCADO (cada pareja: con la regla / con riesgo fijo igual a su media)');
for (const [name, rule] of Object.entries(RULES8)) {
  let ok = true; const parts = [];
  for (const k of [0, 1]) {
    const pairs = PERIODS.map((p) => { const a = run(k, S.riskPct, p, rule); return [a, run(k, S.riskPct * a.mult, p)]; });
    const g = (j, from, to) => pairs.slice(from, to).reduce((x, p) => x * p[j].eq / 1000, 1), dd = (j) => Math.max(...pairs.map((p) => p[j].dd));
    if (!(g(0, 0, 2) > g(1, 0, 2) && g(0, 2, 3) > g(1, 2, 3) && dd(0) <= dd(1) + 0.005)) ok = false;
    parts.push(LISTS[k][0] + ': ' + pairs.map(([a, b], j) => `${PERIODS[j][0]} ${Math.round(a.eq)}/${Math.round(b.eq)}`).join(', ') + `, caída ${Math.round(dd(0) * 100)}/${Math.round(dd(1) * 100)} %`);
  }
  console.log(`  ${ok ? 'APRUEBA ' : 'suspende'}  ${name}\n      ${parts.join('\n      ')}`);
}

// 3. Freno: nivel 5 normalmente; por cada 5 % de caída desde su máximo baja un nivel (4, 3 y como mínimo 2)
console.log('\n3. FRENO: bajar de nivel cuando el bot va en caída (con freno / nivel 5 siempre)');
for (const k of [0, 1]) {
  console.log('  ' + LISTS[k][0] + ': ' + PERIODS.map((p) => {
    const t0 = PaperTrader.prototype.ddMult;
    const b = run(k, S.riskPct, p);
    PaperTrader.prototype.ddMult = function (eq) { const dd = 1 - eq / Math.max(this.peak, eq); return 1 - 0.2 * Math.min(3, Math.floor(dd / 0.05)); };
    const a = run(k, S.riskPct, p);
    PaperTrader.prototype.ddMult = t0;
    return `${p[0]}: ${cell(a)} / ${cell(b)}`;
  }).join('  |  '));
}
