// Búsqueda de estrategias de VENTA EN CORTO.
//
//   node src/buscar_ventas.js
//
// 30 variantes × 2 temporalidades (1h y 4h) × 2 grupos de mercados (12 grandes y 46).
// Cada señal se convierte en una operación con costes (comisión, deslizamiento y financiación del corto).
// Se elige SOLO con 2023–2024 y se examina con 2025–hoy. Y se compara con vender en momentos al azar.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { ROOT, TF_MS, resample } from './candles.js';
import { atr, ema } from './indicators.js';
import { loadUniverse } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { shortCandidates } from './ventas.js';

const S = config.simulator;
const FEE = config.intraday.feePct;
const SLIP = config.intraday.slippagePct;
const FUNDING = 0.0001; // por cada 8 horas
const SPLIT = Date.parse(S.split + 'T00:00:00Z');
const twelve = new Set(S.symbols);

const { markets: m1h } = await loadUniverse(S.research, '1h', S.start);
const ctxAt = contextLookup(await loadContext());
const byTf = {
  '1h': m1h,
  '4h': m1h.map((m) => ({ sym: m.sym, candles: resample(m.candles, '1h', '4h') })),
};

// Simula operaciones de una lista de señales en un mercado (una a la vez) y devuelve [{ t, r }]
function trades(candles, signalAt) {
  const out = [];
  for (let i = 201; i < candles.length - 1; i++) {
    const sig = signalAt(i);
    if (!sig) continue;
    const j = i + 1;
    const entry = candles[j].o * (1 - SLIP);
    const stop = candles[j].o + sig.stopDist;
    const tp = candles[j].o - sig.tpDist;
    let exit = null;
    let k = j;
    for (; k < candles.length; k++) {
      const x = candles[k];
      if (x.h >= stop) exit = Math.max(stop, x.o) * (1 + SLIP);
      else if (x.l <= tp) exit = Math.min(tp, x.o);
      else if (sig.maxBars && k - j + 1 >= sig.maxBars) exit = x.c * (1 + SLIP);
      if (exit != null) break;
    }
    if (exit == null) break; // sigue abierta al final de los datos
    const funding = entry * FUNDING * ((candles[k].t - candles[j].t) / (8 * 36e5));
    out.push({ t: candles[j].t, r: (entry - exit - FEE * (entry + exit) - funding) / sig.stopDist });
    i = k; // no se abre otra en este mercado hasta cerrar esta
  }
  return out;
}

function stats(list) {
  const n = list.length;
  const sum = list.reduce((a, x) => a + x.r, 0);
  const win = list.filter((x) => x.r > 0).reduce((a, x) => a + x.r, 0);
  const loss = -list.filter((x) => x.r <= 0).reduce((a, x) => a + x.r, 0);
  return { n, avg: n ? sum / n : 0, pf: loss ? win / loss : 0 };
}

const days = { train: (SPLIT - Date.parse(S.start)) / 864e5, test: (Date.now() - SPLIT) / 864e5 };
const split = (list, uni) => {
  const sel = list.filter((x) => uni(x.sym));
  return { train: stats(sel.filter((x) => x.t < SPLIT)), test: stats(sel.filter((x) => x.t >= SPLIT)) };
};
const universes = { 12: (s) => twelve.has(s), 46: () => true };

// Línea base: vender en momentos al azar (con la misma frecuencia), con stop 2 ATR y objetivo 2:1 y 3:1
function randomBaseline(tf, rr, trendOnly) {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const all = [];
  for (let rep = 0; rep < 10; rep++) {
    for (const m of byTf[tf]) {
      const a = atr(m.candles);
      const e = ema(m.candles.map((x) => x.c), 200);
      const list = trades(m.candles, (i) => (rnd() < 0.01 && (!trendOnly || m.candles[i].c < e[i]) && a[i] > 0 ? { stopDist: 2 * a[i], tpDist: rr * 2 * a[i] } : null));
      all.push(...list.map((x) => ({ ...x, sym: m.sym })));
    }
  }
  return all;
}

const results = [];
console.log('Vender al azar (para comparar):');
for (const tf of ['1h', '4h']) {
  for (const rr of [2, 3]) {
    for (const trendOnly of [false, true]) {
      const r = split(randomBaseline(tf, rr, trendOnly), universes[46]);
      console.log(`  ${tf} ${rr}:1 ${trendOnly ? 'bajo la media de 200' : 'en cualquier momento '}: 2023–24 ${r.train.avg.toFixed(3)} R · 2025–hoy ${r.test.avg.toFixed(3)} R`);
    }
  }
}

for (const tf of ['1h', '4h']) {
  const btc = byTf[tf].find((m) => m.sym === 'BTCUSDT').candles;
  for (const s of shortCandidates) {
    const list = [];
    for (const m of byTf[tf]) {
      const d = s.prepare(m.candles, { btc, ctxAt });
      list.push(...trades(m.candles, (i) => s.entry(i, d, m.candles)).map((x) => ({ ...x, sym: m.sym })));
    }
    for (const [u, f] of Object.entries(universes)) {
      const r = split(list, f);
      results.push({ id: s.id, label: s.label, tf, universe: u, ...r, perDayTrain: r.train.n / days.train, perDayTest: r.test.n / days.test });
    }
  }
  process.stdout.write(`  ${tf} hecho\n`);
}

// Elegir solo con 2023–2024: media ≥ 0,10 R, factor de beneficio ≥ 1,15 y al menos 100 operaciones
const chosen = results.filter((r) => r.train.avg >= 0.1 && r.train.pf >= 1.15 && r.train.n >= 100).sort((a, b) => b.train.avg - a.train.avg);
const fmt = (x) => `${x.avg >= 0 ? '+' : ''}${x.avg.toFixed(2)} R (${x.n} ops, PF ${x.pf.toFixed(2)})`;
console.log(`\nElegidas con 2023–2024 (${chosen.length} de ${results.length}):`);
for (const r of chosen) console.log(`  ${r.tf} · ${r.universe} mercados · ${r.label}\n      2023–24 ${fmt(r.train)}   ->   2025–hoy ${fmt(r.test)}   ${r.test.avg > 0.05 && r.test.pf > 1.1 ? 'APRUEBA' : 'suspende'}`);

console.log('\nLas 10 mejores en 2023–2024 aunque no lleguen al mínimo:');
for (const r of [...results].sort((a, b) => b.train.avg - a.train.avg).slice(0, 10)) console.log(`  ${r.tf} · ${r.universe} · ${r.id}: 2023–24 ${fmt(r.train)} -> 2025–hoy ${fmt(r.test)}`);

const families = {};
for (const r of results) {
  const fam = r.id.split('_').slice(0, 2).join('_');
  (families[fam] ||= []).push(r);
}
console.log('\nMedia por familia (todas sus variantes):');
for (const [fam, rs] of Object.entries(families)) {
  const avg = (k) => rs.reduce((a, r) => a + r[k].avg, 0) / rs.length;
  console.log(`  ${fam.padEnd(18)} 2023–24 ${avg('train').toFixed(3)} R · 2025–hoy ${avg('test').toFixed(3)} R`);
}
await fs.writeFile(path.join(ROOT, 'resultados', 'busqueda_ventas.json'), JSON.stringify(results, null, 2));
