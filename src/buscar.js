// Búsqueda de una estrategia rápida: cada variante se prueba a la vez en los 12 mercados
// (1.000 € repartidos a partes iguales) con comisiones bajas.
// Aprobada = gana en las dos etapas, gana en la mayoría de mercados y hace al menos 5 operaciones al día en total.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { loadCandles, resample, ROOT } from './candles.js';
import { intradayCandidates } from './intradia.js';
import { backtest, summarize } from './backtest.js';

// Temporalidad opcional: node src/buscar.js --tf=1h  (se construye agrupando las velas de 15m)
const tfArg = process.argv.find((a) => a.startsWith('--tf='))?.slice(5);
const X = { ...config.intraday, timeframe: tfArg || config.intraday.timeframe };
const N = X.symbols.length;
const MIN_TRADES_DAY = Number(process.argv.find((a) => a.startsWith('--min='))?.slice(6)) || 5;
const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';

const costs = (fee, slip) => ({ feePct: fee, slippagePct: slip });
const LOW = costs(X.feePct, X.slippagePct);

const markets = [];
for (const id of X.symbols) {
  const base = await loadCandles(id, config.intraday.timeframe);
  const candles = X.timeframe === config.intraday.timeframe ? base : resample(base, config.intraday.timeframe, X.timeframe);
  const from = Math.max(1, candles.findIndex((c) => c.t >= Date.parse(X.start + 'T00:00:00Z')));
  const split = candles.findIndex((c) => c.t >= Date.parse(X.split + 'T00:00:00Z'));
  markets.push({ id, candles, P: { antes: { from, to: split }, despues: { from: split, to: candles.length } } });
}

// Suma las curvas diarias de todos los mercados y calcula la peor racha del conjunto
function combine(curves) {
  const byDay = new Map();
  for (const curve of curves)
    for (const p of curve) {
      const d = Math.floor(p.t / 864e5);
      byDay.set(d, (byDay.get(d) || 0) + p.v / N);
    }
  const pts = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([d, v]) => ({ t: d * 864e5, v }));
  let peak = -Infinity;
  let worst = 0;
  for (const p of pts) {
    peak = Math.max(peak, p.v);
    worst = Math.max(worst, peak - p.v);
  }
  return { pts, worst };
}

function evaluate(s, cost) {
  const out = { id: s.id, label: s.label, description: s.description, family: s.family, params: s.params };
  for (const k of ['antes', 'despues']) {
    let final = 0;
    let trades = 0;
    let wins = 0;
    let days = 0;
    let positive = 0;
    const curves = [];
    for (const m of markets) {
      const ind = s.prepare(m.candles);
      const o = { capital: 1000, ...cost, riskPct: config.riskPerTradePct, dailyLossLimitPct: config.dailyLossLimitPct, killDD: 1, rr: s.rr, ...m.P[k] };
      const res = backtest(m.candles, ind, s, o);
      const sum = summarize(res, o, m.candles);
      final += res.finalEquity / N;
      trades += sum.trades;
      wins += sum.trades * sum.winRate;
      days = sum.years * 365.25;
      if (res.finalEquity > 1000) positive++;
      curves.push(res.curve);
    }
    const comb = combine(curves);
    out[k] = { final, tradesPerDay: trades / days, winRate: trades ? wins / trades : 0, positive, worst: comb.worst, curve: comb.pts };
  }
  out.approved = out.antes.final > 1000 && out.despues.final > 1000 && out.despues.positive >= Math.ceil(N * 0.6) && out.despues.tradesPerDay >= MIN_TRADES_DAY;
  return out;
}

console.log(`Probando ${intradayCandidates.length} variantes en ${N} mercados (velas de ${X.timeframe})…`);
const results = [];
for (const s of intradayCandidates) {
  const r = evaluate(s, LOW);
  results.push(r);
  console.log(
    `${r.approved ? 'OK ' : '   '}${r.label.padEnd(62)} antes ${eur(r.antes.final).padStart(8)} | después ${eur(r.despues.final).padStart(8)} | ${r.despues.tradesPerDay.toFixed(1).padStart(5)} ops/día | aciertos ${Math.round(r.despues.winRate * 100)}% | ${r.despues.positive}/${N} mercados ganan | peor racha ${eur(r.despues.worst)}`
  );
}

results.sort((a, b) => (b.approved - a.approved) || b.despues.final - a.despues.final);
const best = results[0];

// ¿Cuánto depende de las comisiones la mejor?
const sens = {};
if (best) {
  const s = intradayCandidates.find((x) => x.id === best.id);
  for (const [k, c] of Object.entries({ cero: costs(0, 0), bajas: LOW, normales: costs(0.001, 0.0005) })) {
    const r = evaluate(s, c);
    sens[k] = { antes: r.antes.final, despues: r.despues.final };
  }
  console.log(`\nMejor: ${best.label} (${best.approved ? 'APROBADA' : 'NO aprobada'})`);
  console.log(`  Con comisiones cero:    ${eur(sens.cero.antes)} / ${eur(sens.cero.despues)}`);
  console.log(`  Con comisiones bajas:   ${eur(sens.bajas.antes)} / ${eur(sens.bajas.despues)}`);
  console.log(`  Con comisiones normales: ${eur(sens.normales.antes)} / ${eur(sens.normales.despues)}`);
}

await fs.mkdir(path.join(ROOT, 'resultados'), { recursive: true });
await fs.writeFile(
  path.join(ROOT, 'resultados', `busqueda_${X.timeframe}.json`),
  JSON.stringify({ generatedAt: new Date().toISOString(), settings: X, best: best && { ...best, sensitivity: sens }, results: results.map(({ antes, despues, ...r }) => ({ ...r, antes: { ...antes, curve: undefined }, despues: { ...despues, curve: undefined } })) }, null, 2)
);
console.log(`\nGuardado en resultados/busqueda_${X.timeframe}.json`);
