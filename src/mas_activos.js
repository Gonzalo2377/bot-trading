// ¿Gana alcance el bot si vigila más cosas que las 12 criptos? Reglas decididas ANTES de mirar resultados:
//
//  1. Bolsas, metales, energía, agrícolas, bonos, divisas y grandes empresas (velas diarias, desde 2005):
//     la misma idea que el bot (ruptura del máximo de 20 días con la media de 200 a favor, stop 2 ATR, objetivo 3:1),
//     solo compras y también compras + ventas en corto. 1.000 € por grupo, 0,5 % de riesgo, máx. 6 + 6 abiertas.
//     Costes: 0,05 % de comisión + 0,03 % de deslizamiento por lado; mantener un corto, ~1 % al año.
//  2. Más criptomonedas: el bot de ahora con las 12 de siempre frente a todas las que tenemos con datos desde 2023.
//  3. Mezcla: el grupo que mejor fue en 2012–2022 (sin mirar 2023–hoy) se junta con el bot cripto, mitad y mitad.
//
//   node src/descargar_activos.js   (antes, para tener los precios)
//   node src/mas_activos.js
import { config } from '../config.js';
import { TF_MS, loadCandles, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { loadUniverse, makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { GRUPOS } from './activos.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2012–2022', D('2012-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const pc = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x * 100)) + ' %';

// ---------- 1. Activos no cripto, velas diarias ----------
const daily = {};
for (const ids of Object.values(GRUPOS)) for (const id of Object.keys(ids)) daily[id] = idx(id, (await loadCandles(id, '1d')).map((x) => ({ ...x, t: Math.floor(x.t / DAY) * DAY }))); // algunos fondos vienen a las 13:30/14:30 UTC: todos a las 0:00

function runDaily(ids, lados, from, to) {
  const st = make('ruptura', { n: 20, rr: 3, stopAtr: 2, lados });
  const trader = new PaperTrader({ capital: 1000, feePct: 0.0005, slippagePct: 0.0003, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: st, maxOpen: 6, maxOpenShort: 6, fundingPct: 0.01 / (365 * 3) });
  const markets = ids.map((id) => ({ ...daily[id] }));
  const step = makeStepper({ markets, strategy: st, trader, brain: null, ctxAt, tf: '1d', rules: { maxOpen: 6, maxOpenShort: 6 } });
  const start = Math.min(...markets.map((m) => m.candles[0].t));
  const curve = new Map();
  for (let t = start; t < to; t += DAY) {
    step(t, t >= from);
    if (t >= from) curve.set(t + DAY, trader.equity());
  }
  return { trader, curve };
}
const ddOf = (curve) => { let pk = 0, dd = 0; for (const v of curve.values()) { pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); } return dd; };
const line = (r) => `${eur(r.trader.equity()).padStart(7)} (caída ${String(Math.round(ddOf(r.curve) * 100)).padStart(2)} %, ${String(r.trader.trades.length).padStart(3)} ops)`;

console.log('1. LA MISMA IDEA EN OTROS MERCADOS (velas diarias, 1.000 € por grupo)');
console.log('   ' + ''.padEnd(34) + PERIODS.map(([p]) => p.padEnd(31)).join(''));
const score = {};
for (const lados of ['compras', 'ambos']) {
  console.log(lados === 'compras' ? '  Solo compras:' : '  Compras y ventas en corto:');
  for (const [g, ids] of [...Object.entries(GRUPOS), ['TODOS JUNTOS', Object.assign({}, ...Object.values(GRUPOS))]]) {
    const rs = PERIODS.map(([, f, t]) => runDaily(Object.keys(ids), lados, f, t));
    const old = rs[0];
    score[`${g}|${lados}`] = (old.trader.equity() / 1000 - 1) / Math.max(0.05, ddOf(old.curve)); // ganancia / caída, solo 2012–2022
    console.log(`    ${g.padEnd(30)} ${rs.map(line).join('  ')}`);
  }
}

// ---------- 2. Más criptomonedas con el bot de ahora ----------
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
async function runCrypto(symbols, from, to) {
  const { markets } = await loadUniverse(symbols, '1h', S.start);
  const m4 = () => markets.map((m) => idx(m.sym, resample(m.candles, '1h', '4h')));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets: markets.map((m) => ({ ...m })), strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  const end = Math.min(to, Math.min(...markets.map((m) => m.candles.at(-1).t)));
  const curve = new Map();
  for (let t = D(S.start); t <= end; t += H) {
    step(t, t >= from);
    if (t >= from && (t + H) % DAY === 0) curve.set(t + H, trader.equity());
  }
  return { trader, curve, n: markets.length };
}
const all = config.simulator.research || [];
console.log('\n2. MÁS CRIPTOMONEDAS (el bot de ahora, velas de 4 h, costes realistas)');
const cr = {};
for (const [name, syms] of [['Las 12 de siempre', S.symbols], ['Todas las que tenemos', [...new Set([...S.symbols, ...all])]]]) {
  const rs = [];
  for (const [, f, t] of PERIODS.slice(1)) rs.push(await runCrypto(syms, f, t));
  cr[name] = rs;
  console.log(`    ${(name + ` (${rs[0].n})`).padEnd(30)} ${rs.map((r, k) => PERIODS[k + 1][0] + ': ' + line(r)).join('  ')}`);
}

// ---------- 3. Mezcla mitad cripto, mitad el mejor grupo de 2012–2022 ----------
const best = Object.entries(score).filter(([k]) => !k.startsWith('TODOS')).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
const bestAll = Object.entries(score).filter(([k]) => k.startsWith('TODOS')).sort((a, b) => b[1] - a[1])[0][0];
console.log(`\n3. MEZCLA: 500 € en el bot cripto + 500 € en otro grupo (elegido solo con 2012–2022)`);
const mix = (a, b) => { // dos curvas que empiezan en 1.000 €: media de las dos, arrastrando el último valor los días sin datos
  const ts = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y);
  let va = 1000, vb = 1000; const out = new Map();
  for (const t of ts) { va = a.get(t) ?? va; vb = b.get(t) ?? vb; out.set(t, (va + vb) / 2); }
  return out;
};
console.log(`    ${'Solo el bot cripto'.padEnd(44)} ${cr['Las 12 de siempre'].map((r, k) => `${PERIODS[k + 1][0]}: ${eur(r.trader.equity())} (caída ${Math.round(ddOf(r.curve) * 100)} %)`).join('  ')}`);
for (const key of [...best, bestAll]) {
  const [g, lados] = key.split('|');
  const ids = g === 'TODOS JUNTOS' ? Object.assign({}, ...Object.values(GRUPOS)) : GRUPOS[g];
  const parts = PERIODS.slice(1).map(([, f, t], k) => {
    const m = mix(cr['Las 12 de siempre'][k].curve, runDaily(Object.keys(ids), lados, f, t).curve);
    return `${PERIODS[k + 1][0]}: ${eur([...m.values()].at(-1))} (caída ${Math.round(ddOf(m) * 100)} %)`;
  });
  console.log(`    ${('+ ' + g + (lados === 'ambos' ? ' (compras y cortos)' : ' (solo compras)')).padEnd(44)} ${parts.join('  ')}`);
}
