// ¿Se puede ganar operando movimientos pequeños, revisando cada minuto?
//
//   node src/descargar_1m.js   (antes, para tener las velas de 1 minuto)
//   node src/buscar_minutos.js
//
// Prueba estrategias rápidas con velas de 1 y 5 minutos en las 6 criptos más líquidas, con cuatro niveles de costes:
//   normal     : 0,10 % de comisión por lado + 0,02 % de deslizamiento (lo típico pagando como "taker")
//   bajo       : 0,02 % + 0,01 %
//   revolut_x  : entrar y cobrar con órdenes limitadas al 0 % (maker), el stop paga 0,09 % + 0,02 %
//   cero       : sin ningún coste (imposible en la realidad; sirve para ver si hay ventaja de verdad)
// Primera mitad de los datos = entrenamiento, segunda mitad = examen a ciegas.

import { TF_MS, loadCandles, resample } from './candles.js';
import { atr } from './indicators.js';
import { make } from './intradia.js';
import { config } from '../config.js';

const SCALP_SYMBOLS = config.scalp.symbols;

const COSTS = {
  normal: { fe: 0.001, se: 0.0002, ftp: 0.001, stp: 0.0002, fs: 0.001, ss: 0.0002 },
  bajo: { fe: 0.0002, se: 0.0001, ftp: 0.0002, stp: 0.0001, fs: 0.0002, ss: 0.0001 },
  revolut_x: { fe: 0, se: 0, ftp: 0, stp: 0, fs: 0.0009, ss: 0.0002 },
  cero: { fe: 0, se: 0, ftp: 0, stp: 0, fs: 0, ss: 0 },
};
const CK = Object.keys(COSTS);

const candidates = [
  ...[15, 60, 240].flatMap((n) => [1.5, 3].flatMap((rr) => [2, 5].map((stopAtr) => make('ruptura', { n, rr, stopAtr })))),
  ...[1.5, 3].flatMap((stopAtr) => [false, true].map((trend) => make('rebote_bollinger', { k: 2.5, stopAtr, trend }))),
  ...[2, 4].map((stopAtr) => make('rsi2', { th: 5, stopAtr })),
  ...[2, 3].map((dist) => make('vuelta_vwap', { dist, stopAtr: 2 })),
  make('envolvente', { rr: 2 }),
];

// Simula compras (una a la vez por mercado) y guarda los precios en bruto; los costes se aplican después
function trades(candles, signalAt) {
  const out = [];
  for (let i = 201; i < candles.length - 1; i++) {
    const sig = signalAt(i);
    if (!sig) continue;
    const j = i + 1;
    const entry = candles[j].o;
    const stop = entry - sig.stopDist;
    const tp = entry + (sig.tpDist ?? 2 * sig.stopDist);
    let exit = null;
    let kind = null;
    let k = j;
    for (; k < candles.length; k++) {
      const x = candles[k];
      if (x.l <= stop) [exit, kind] = [Math.min(stop, x.o), 'stop'];
      else if (x.h >= tp) [exit, kind] = [Math.max(tp, x.o), 'tp'];
      else if (sig.maxBars && k - j + 1 >= sig.maxBars) [exit, kind] = [x.c, 'stop']; // salida a mercado
      if (exit != null) break;
    }
    if (exit == null) break;
    out.push({ t: candles[j].t, entry, exit, kind, risk: sig.stopDist });
    i = k;
  }
  return out;
}

function rOf(tr, c) {
  const e = tr.entry * (1 + c.se) * (1 + c.fe);
  const x = tr.kind === 'tp' ? tr.exit * (1 - c.stp) * (1 - c.ftp) : tr.exit * (1 - c.ss) * (1 - c.fs);
  return (x - e) / tr.risk;
}

const data = {};
for (const sym of SCALP_SYMBOLS) {
  const m1 = await loadCandles(sym, '1m');
  data[sym] = { '1m': m1, '5m': resample(m1, '1m', '5m') };
}
const t0 = data.BTCUSDT['1m'][0].t;
const t1 = data.BTCUSDT['1m'].at(-1).t;
const MID = (t0 + t1) / 2;
const halfDays = (t1 - t0) / 2 / 864e5;
console.log(`Datos: ${new Date(t0).toLocaleDateString('es-ES')} a ${new Date(t1).toLocaleDateString('es-ES')} · examen desde ${new Date(MID).toLocaleDateString('es-ES')}\n`);

const summarize = (list) => {
  const res = {};
  for (const [half, f] of [['train', (x) => x.t < MID], ['test', (x) => x.t >= MID]]) {
    const sel = list.filter(f);
    res[half] = { n: sel.length, perDay: sel.length / halfDays, stopPct: sel.length ? (sel.reduce((a, x) => a + x.risk / x.entry, 0) / sel.length) * 100 : 0 };
    for (const k of CK) res[half][k] = sel.length ? sel.reduce((a, x) => a + rOf(x, COSTS[k]), 0) / sel.length : 0;
  }
  return res;
};

const rows = [];
for (const tf of ['1m', '5m']) {
  // Línea base: comprar al azar con stop 2 ATR y objetivo 2:1
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const rand = [];
  for (const sym of SCALP_SYMBOLS) {
    const cs = data[sym][tf];
    const a = atr(cs);
    rand.push(...trades(cs, (i) => (rnd() < 0.01 && a[i] > 0 ? { stopDist: 2 * a[i], tpDist: 4 * a[i] } : null)));
  }
  rows.push({ tf, label: 'AL AZAR (comparación)', ...summarize(rand) });

  for (const s of candidates) {
    const list = [];
    for (const sym of SCALP_SYMBOLS) {
      const cs = data[sym][tf];
      const d = s.prepare(cs);
      list.push(...trades(cs, (i) => s.entry(i, d, cs)));
    }
    rows.push({ tf, label: s.label + (s.id.includes('_s5') ? ' stop amplio' : ''), id: s.id, ...summarize(list) });
  }
  console.log(`${tf} hecho`);
}

const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
console.log('\nResultado medio por operación en R (1 R = lo que se arriesga). Formato: entrenamiento / examen');
console.log('temp  ops/día  stop medio   normal        bajo          revolut_x     cero          estrategia');
for (const r of rows) {
  const cell = (k) => `${f(r.train[k])}/${f(r.test[k])}`.padEnd(14);
  console.log(`${r.tf.padEnd(5)} ${r.test.perDay.toFixed(0).padStart(6)}   ${r.test.stopPct.toFixed(2).padStart(6)} %   ${CK.map(cell).join('')}${r.label}`);
}

const ok = rows.filter((r) => r.id && r.train.revolut_x > 0.05 && r.test.revolut_x > 0.05);
console.log(`\nGanan con costes de Revolut X en entrenamiento Y examen (más de +0,05 R): ${ok.length}`);
for (const r of ok) console.log(`  ${r.tf} · ${r.label}: ${f(r.train.revolut_x)} / ${f(r.test.revolut_x)} R · ${r.test.perDay.toFixed(0)} ops/día · con 5 € por operación ≈ ${(r.test.revolut_x * 5 * r.test.perDay * 30).toFixed(0)} € al mes`);
const okLow = rows.filter((r) => r.id && r.train.bajo > 0.05 && r.test.bajo > 0.05);
console.log(`Ganan con costes bajos en entrenamiento Y examen: ${okLow.length}`);
for (const r of okLow) console.log(`  ${r.tf} · ${r.label}: ${f(r.train.bajo)} / ${f(r.test.bajo)} R · ${r.test.perDay.toFixed(0)} ops/día`);
