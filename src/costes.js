// ¿Las operaciones rápidas (varias al día) ganarían si las comisiones fueran casi nulas?
// Prueba todas las estrategias a 3:1 en velas cortas con tres niveles de coste.

import { config } from '../config.js';
import { loadCandles } from './candles.js';
import { goldStrategies, randomStrategy } from './patterns.js';
import { backtest, summarize } from './backtest.js';

const SCENARIOS = [
  { id: 'actuales', label: 'Costes actuales (0,1 % + 0,05 %)', feePct: 0.001, slippagePct: 0.0005 },
  { id: 'casi_nulos', label: 'Casi nulos (0,02 % + 0,01 %)', feePct: 0.0002, slippagePct: 0.0001 },
  { id: 'cero', label: 'Cero absoluto (imposible en la realidad)', feePct: 0, slippagePct: 0 },
];
const TESTS = [
  ['PAXGUSDT', '1h'],
  ['BTCUSDT', '15m'],
  ['BTCUSDT', '1h'],
  ['ETHUSDT', '15m'],
  ['ETHUSDT', '1h'],
];
const RANDOM_TRIES = 10;
const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';

for (const [id, tf] of TESTS) {
  const m = config.markets.find((x) => x.id === id);
  const candles = await loadCandles(id, tf);
  const split = candles.findIndex((c) => c.t >= Date.parse(m.split + 'T00:00:00Z'));
  const P = { antes: { from: 1, to: split }, despues: { from: split, to: candles.length } };
  const prepared = goldStrategies.map((s) => ({ s, ind: s.prepare(candles) }));
  const randoms = Array.from({ length: RANDOM_TRIES }, (_, k) => {
    const s = randomStrategy((k + 1) * 104729, 0.01);
    return { s, ind: s.prepare(candles) };
  });

  console.log(`\n=== ${m.name} · velas de ${tf} ===`);
  for (const sc of SCENARIOS) {
    const opts = (p) => ({
      capital: 1000,
      feePct: sc.feePct,
      slippagePct: sc.slippagePct,
      riskPct: config.riskPerTradePct,
      dailyLossLimitPct: config.dailyLossLimitPct,
      killDD: config.killSwitchDrawdownPct,
      rr: 3,
      ...p,
    });
    const run = ({ s, ind }, p) => summarize(backtest(candles, ind, s, opts(p)), opts(p), candles);
    const rand = {};
    for (const k of Object.keys(P)) {
      const finals = randoms.map((r) => run(r, P[k]).finalEquity).sort((a, b) => a - b);
      rand[k] = finals[Math.floor(finals.length / 2)];
    }
    const rows = prepared.map((x) => ({ label: x.s.label, antes: run(x, P.antes), despues: run(x, P.despues) }));
    const ok = rows.filter(
      (r) => r.antes.finalEquity > 1000 && r.despues.finalEquity > 1000 && r.antes.finalEquity > rand.antes && r.despues.finalEquity > rand.despues && r.antes.trades >= 30
    );
    const best = [...rows].sort((a, b) => b.despues.finalEquity - a.despues.finalEquity)[0];
    const perDay = (r) => (r.despues.tradesPerMonth / 30).toFixed(1);
    console.log(
      `${sc.label.padEnd(42)} aprobadas ${ok.length}/${rows.length} | azar: ${eur(rand.antes)} / ${eur(rand.despues)} | mejor: ${best.label} ${eur(best.antes.finalEquity)} / ${eur(best.despues.finalEquity)} (${perDay(best)} ops/día)`
    );
    for (const r of ok) console.log(`    APROBADA: ${r.label}: ${eur(r.antes.finalEquity)} / ${eur(r.despues.finalEquity)}, ${perDay(r)} ops/día, peor racha ${eur(r.despues.maxDDAbs)}`);
  }
}
