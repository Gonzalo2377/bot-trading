// ¿Qué pasa si se quita la regla "10 % peor que Bitcoin" de las ventas en corto?
// Reglas decididas ANTES de mirar resultados:
//  - Se prueban: la regla de ahora (10 %), sin regla, y 0 %, 5 %, 15 % y 20 %, más "sin ventas en corto" de referencia.
//  - Todo lo demás igual: Bitcoin bajista, mínimo de 4 días roto, stop 2 ATR, objetivo 2:1, máx. 6 cortos, costes realistas.
//  - Tres periodos (2022, 2023–24, 2025–hoy) y dos listas (las 12 de ahora y las 12 más negociadas de 2022).
//  - Solo se cambiaría si mejora los tres periodos con las dos listas.
//   node src/regla_btc.js
//   node src/regla_btc.js --fino   (todos los porcentajes del 0 al 20 %, y si el mejor de 2022–24 aguanta a ciegas en 2025–hoy)
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, loadCandles, dataFile } from './candles.js';
import { make } from './intradia.js';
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
const long = make(S.strategy.family, S.strategy.params);
const base = S.short.strategy.params;

function run(symbols, short, [, from, to], maxShort = S.rules.maxOpenShort) {
  const markets = symbols.map((s) => idx(s, C1[s]));
  const m4 = () => symbols.map((s) => idx(s, C4[s]));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: maxShort });
  const extra = [{ strategy: long, tf: '4h', markets: m4() }];
  if (short) extra.push({ strategy: short, tf: '4h', markets: m4() });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: { ...S.rules, maxOpenShort: maxShort }, extra });
  const end = Math.min(to - H, ...markets.map((m) => m.candles.at(-1).t));
  let pk = 1000, dd = 0;
  for (let t = START; t <= end; t += H) {
    step(t, t >= from);
    if (t >= from) { const e = trader.equity(); pk = Math.max(pk, e); dd = Math.max(dd, 1 - e / pk); }
  }
  return { trader, dd };
}
const gapShort = (gap) => makeShort('debil_vs_btc', { ...base, gap });
if (process.argv.includes('--fino')) {
  // "Encadenado": 1.000 € que pasan por los tres periodos seguidos. La media de vecinos (±2) quita el ruido de un número suelto.
  const G = [...Array(21).keys()], avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const all = [];
  for (const [lname, list] of LISTS) {
    const rows = G.map((g) => { const rs = PERIODS.map((p) => run(list, gapShort(g), p)); return { g, eq: rs.map((r) => r.trader.equity() / 1000), dd: Math.max(...rs.map((r) => r.dd)), n: rs.reduce((a, r) => a + r.trader.trades.filter((x) => x.side === 'short').length, 0) }; });
    all.push(rows);
    console.log('\n' + lname + ' · %: 2022 | 2023–24 | 2025–hoy | encadenado | media con vecinos | peor caída | cortos');
    const ch = rows.map((r) => r.eq.reduce((a, b) => a * b, 1000));
    rows.forEach((r, i) => console.log(`  ${String(r.g).padStart(2)} %: ${r.eq.map((e) => String(Math.round(e * 1000)).padStart(5)).join(' ')} | ${String(Math.round(ch[i])).padStart(5)} | ${String(Math.round(avg(ch.slice(Math.max(0, i - 2), i + 3)))).padStart(5)} | ${Math.round(r.dd * 100)} % | ${r.n}`));
  }
  console.log('\nElegir a ciegas: el mejor con 2022 + 2023–24, y qué puesto saca en 2025–hoy (de 21):');
  all.forEach((rows, k) => {
    const rank = (val) => [...rows].sort((a, b) => val(b) - val(a)).map((r) => r.g);
    const train = rank((r) => r.eq[0] * r.eq[1]), test = rank((r) => r.eq[2]);
    console.log(`  ${LISTS[k][0]}: mejor antes ${train[0]} % -> puesto ${test.indexOf(train[0]) + 1} después · el 10 %: puesto ${train.indexOf(10) + 1} antes, ${test.indexOf(10) + 1} después · mejor en 2025–hoy: ${test[0]} %`);
  });
  process.exit(0);
}
const VARIANTS = [['Regla de ahora (10 %)', gapShort(10)], ['SIN LA REGLA', gapShort(-1e6)], ['0 % (peor que BTC)', gapShort(0)], ['5 %', gapShort(5)], ['15 %', gapShort(15)], ['20 %', gapShort(20)], ['Sin ventas en corto', null]];
for (const [lname, list] of LISTS) {
  console.log('\n' + lname + ' (1.000 € en cada periodo):');
  for (const [name, sh] of VARIANTS) {
    console.log('  ' + name.padEnd(22) + PERIODS.map((p) => {
      const r = run(list, sh, p), a = r.trader.trades.filter((x) => x.side === 'short');
      const pnl = a.reduce((x, y) => x + y.pnl, 0);
      return `${p[0]}: ${String(Math.round(r.trader.equity())).padStart(4)} € caída ${String(Math.round(r.dd * 100)).padStart(2)} % · ${String(a.length).padStart(3)} cortos ${(pnl >= 0 ? '+' : '') + Math.round(pnl)} € ac. ${Math.round((a.filter((x) => x.pnl > 0).length / (a.length || 1)) * 100)} %`;
    }).join('  |  '));
  }
}

// ¿Qué tal salen las señales que la regla descarta? Todas las señales, sin límite de huecos, según lo peor/mejor que iba la moneda
console.log('\nTodas las señales de corto, según cómo iba la moneda frente a Bitcoin (R = veces lo arriesgado, ya con comisiones):');
const SYM_OF = new Map(Object.entries(C4).map(([s, c]) => [c, s]));
const B = [['10 % peor o más (las de ahora)', -Infinity, -0.1], ['entre 0 y 10 % peor', -0.1, 0], ['igual o mejor que BTC', 0, Infinity]];
for (const [lname, list] of LISTS) {
  const tot = B.map(() => []);
  for (const p of PERIODS) {
    const diffs = new Map(), s0 = gapShort(-1e6);
    const spy = { ...s0, entry: (i, d, c) => { const s = s0.entry(i, d, c); if (s) diffs.set(SYM_OF.get(c) + (c[i].t + H4), d.rel[i].diff); return s; } };
    const trs = run(list, spy, p, 99).trader.trades.filter((x) => x.side === 'short');
    const out = B.map(([n, a, b], k) => { const x = trs.filter((y) => { const f = diffs.get(y.sym + y.entryTime); return f != null && f >= a && f < b; }); tot[k].push(...x); return `${n}: ${x.length} ops, ${(x.reduce((q, y) => q + y.r, 0) / (x.length || 1)).toFixed(2)} R`; });
    const miss = trs.filter((y) => !diffs.has(y.sym + y.entryTime)).length;
    console.log(`  ${lname}, ${p[0]}: ${out.join('  ·  ')}${miss ? `  (sin clasificar ${miss})` : ''}`);
  }
  console.log(`  ${lname}, TOTAL: ` + B.map(([n], k) => `${n}: ${tot[k].length} ops, ${(tot[k].reduce((q, y) => q + y.r, 0) / (tot[k].length || 1)).toFixed(3)} R`).join('  ·  '));
}
