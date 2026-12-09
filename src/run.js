// Ejecuta todas las combinaciones (mercado x temporalidad x estrategia x ratio)
// en el periodo de entrenamiento y en el de prueba a ciegas, y genera el informe.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { loadCandles, ROOT } from './candles.js';
import { strategies, videoStrategy } from './strategies.js';
import { backtest, buyHold, summarize } from './backtest.js';
import { writeReport } from './report.js';

// Criterios para considerar una combinación "candidata", decididos SOLO con el periodo de entrenamiento
export const CANDIDATE_RULES = { minTrades: 30, minProfitFactor: 1.15, maxDD: 0.25 };

const baseOpts = {
  capital: config.initialCapital,
  feePct: config.feePct,
  slippagePct: config.slippagePct,
  riskPct: config.riskPerTradePct,
  dailyLossLimitPct: config.dailyLossLimitPct,
  killDD: config.killSwitchDrawdownPct,
};

const runs = [];
const benchmarks = [];
const allTrades = []; // para estadísticas agregadas por ratio y temporalidad

for (const m of config.markets) {
  const symbol = m.id;
  const splitMs = Date.parse(m.split + 'T00:00:00Z');
  for (const tf of m.timeframes) {
    const candles = await loadCandles(symbol, tf);
    const split = candles.findIndex((c) => c.t >= splitMs);
    if (split < 300) throw new Error(`Pocos datos antes de ${m.split} en ${symbol} ${tf}`);
    const periods = {
      is: { from: 1, to: split },
      oos: { from: split, to: candles.length },
    };

    const bh = {};
    for (const [k, p] of Object.entries(periods)) {
      const o = { ...baseOpts, ...p };
      const r = buyHold(candles, o);
      bh[k] = { ...summarize({ ...r, trades: [] }, o, candles), curve: k === 'oos' ? r.curve : undefined };
    }
    const period = (from, to) => [candles[from].t, candles[to - 1].t];
    benchmarks.push({ symbol, name: m.name, type: m.type, tf, isRange: period(1, split), oosRange: period(split, candles.length), ...bh });

    const jobs = [];
    for (const s of strategies) for (const rr of config.rewardRatios) jobs.push({ s, rr });
    jobs.push({ s: videoStrategy, rr: null });

    const prepared = new Map();
    for (const { s, rr } of jobs) {
      if (!prepared.has(s.id)) prepared.set(s.id, s.prepare(candles));
      const ind = prepared.get(s.id);
      const row = { symbol, name: m.name, type: m.type, tf, strategy: s.id, label: s.label, rr };
      for (const [k, p] of Object.entries(periods)) {
        const o = { ...baseOpts, ...p, rr };
        const res = backtest(candles, ind, s, o);
        row[k] = summarize(res, o, candles);
        if (k === 'oos') row.oosCurve = res.curve;
        if (rr !== null) for (const t of res.trades) allTrades.push({ tf, type: m.type, rr, period: k, r: t.r, grossPct: t.grossPct, costPct: t.costPct });
      }
      runs.push(row);
    }
    console.log(`${symbol} ${tf}: ${jobs.length} combinaciones probadas (${candles.length} velas)`);
  }
}

// Candidatas: elegidas solo con datos de entrenamiento
for (const r of runs) {
  const m = r.is;
  r.candidate =
    m.trades >= CANDIDATE_RULES.minTrades &&
    m.profitFactor >= CANDIDATE_RULES.minProfitFactor &&
    m.returnPct > 0 &&
    m.maxDD <= CANDIDATE_RULES.maxDD;
}

// Estadísticas por ratio beneficio/riesgo
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const byRR = config.rewardRatios.map((rr) => {
  const t = allTrades.filter((x) => x.rr === rr);
  const wins = t.filter((x) => x.r > 0);
  const losses = t.filter((x) => x.r <= 0);
  const avgWin = mean(wins.map((x) => x.r));
  const avgLoss = Math.abs(mean(losses.map((x) => x.r)));
  return {
    rr,
    trades: t.length,
    winRate: t.length ? wins.length / t.length : 0,
    breakEvenWinRate: avgWin + avgLoss > 0 ? avgLoss / (avgWin + avgLoss) : 0,
    avgR: mean(t.map((x) => x.r)),
    avgWin,
    avgLoss,
  };
});

// Estadísticas por temporalidad: cuánto se comen los costes
const allTFs = [...new Set(config.markets.flatMap((m) => m.timeframes))];
const byTF = allTFs.map((tf) => {
  const t = allTrades.filter((x) => x.tf === tf);
  const avgAbsGross = mean(t.map((x) => Math.abs(x.grossPct)));
  const avgCost = mean(t.map((x) => x.costPct));
  return {
    tf,
    trades: t.length,
    avgAbsGrossPct: avgAbsGross,
    avgCostPct: avgCost,
    costShare: avgAbsGross > 0 ? avgCost / avgAbsGross : 0,
    avgR: mean(t.map((x) => x.r)),
  };
});

const byType = [...new Set(config.markets.map((m) => m.type))].map((type) => {
  const t = allTrades.filter((x) => x.type === type);
  return { type, trades: t.length, winRate: t.length ? t.filter((x) => x.r > 0).length / t.length : 0, avgR: mean(t.map((x) => x.r)) };
});

const results = {
  generatedAt: new Date().toISOString(),
  config,
  candidateRules: CANDIDATE_RULES,
  byType,
  strategies: [...strategies, videoStrategy].map((s) => ({ id: s.id, label: s.label, description: s.description })),
  benchmarks,
  runs,
  byRR,
  byTF,
};

await fs.mkdir(path.join(ROOT, 'resultados'), { recursive: true });
const slim = { ...results, runs: runs.map(({ oosCurve, ...r }) => r), benchmarks: benchmarks.map((b) => ({ ...b, oos: { ...b.oos, curve: undefined } })) };
await fs.writeFile(path.join(ROOT, 'resultados', 'resultados.json'), JSON.stringify(slim, null, 2));
const reportPath = await writeReport(results);

const cands = runs.filter((r) => r.candidate);
console.log(`\nCombinaciones probadas: ${runs.length}`);
console.log(`Candidatas en entrenamiento: ${cands.length}`);
console.log(`De ellas, positivas en la prueba a ciegas: ${cands.filter((r) => r.oos.returnPct > 0).length}`);
console.log(`Informe: ${reportPath}`);
