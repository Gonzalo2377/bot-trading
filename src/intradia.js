// Estrategias rápidas (varias operaciones al día) con variantes de parámetros.
// Dos familias:
//  - Ratio fijo (3:1, 2:1…): rupturas y patrones.
//  - Objetivo por previsión: se prevé que el precio vuelva a su media y el objetivo se pone ahí.

import { sma, ema, rsi, atr, highestPrev, lowestPrev } from './indicators.js';

function bands(c, n, k) {
  const mid = sma(c, n);
  const up = new Array(c.length).fill(NaN);
  const lo = new Array(c.length).fill(NaN);
  for (let i = n - 1; i < c.length; i++) {
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
    const sd = Math.sqrt(v / n);
    up[i] = mid[i] + k * sd;
    lo[i] = mid[i] - k * sd;
  }
  return { mid, up, lo };
}

// VWAP diario: precio medio ponderado por volumen desde las 00:00 UTC
function vwapDaily(candles) {
  const out = new Array(candles.length).fill(NaN);
  let day = null;
  let pv = 0;
  let vol = 0;
  candles.forEach((x, i) => {
    const d = Math.floor(x.t / 864e5);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const tp = (x.h + x.l + x.c) / 3;
    pv += tp * x.v;
    vol += x.v;
    out[i] = vol > 0 ? pv / vol : NaN;
  });
  return out;
}

const basics = (candles) => {
  const c = candles.map((x) => x.c);
  return { c, o: candles.map((x) => x.o), h: candles.map((x) => x.h), l: candles.map((x) => x.l), atr: atr(candles) };
};

export const families = {
  // --- Objetivo por previsión: vuelta a la media ---
  rebote_bollinger: ({ k = 2, stopAtr = 1.5, trend = false, maxBars = 32 }) => ({
    id: `rebote_bollinger_k${k}_s${stopAtr}${trend ? '_tend' : ''}`,
    label: `Rebote en banda de Bollinger (${k}σ${trend ? ', solo con tendencia' : ''})`,
    description: 'El precio cae muy por debajo de su media de las últimas 5 horas. Se prevé que vuelva a la media y el objetivo se pone ahí.',
    prepare(candles) {
      const d = basics(candles);
      return { ...d, ...bands(d.c, 20, k), ema200: ema(d.c, 200) };
    },
    entry(i, d) {
      if (!(d.c[i] < d.lo[i] && d.c[i] > d.o[i]) || !(d.atr[i] > 0)) return null; // cierra bajo la banda pero con vela verde (frena la caída)
      if (trend && !(d.c[i] > d.ema200[i])) return null;
      const tpDist = d.mid[i] - d.c[i];
      if (!(tpDist > 0)) return null;
      return { stopDist: stopAtr * d.atr[i], tpDist, maxBars };
    },
  }),

  rsi2: ({ th = 10, stopAtr = 2, maxBars = 24 }) => ({
    id: `rsi2_${th}_s${stopAtr}`,
    label: `RSI(2) por debajo de ${th}`,
    description: 'Tras una caída brusca de muy corto plazo dentro de una tendencia alcista, se prevé un rebote hasta la media de las últimas 5 velas.',
    prepare(candles) {
      const d = basics(candles);
      return { ...d, rsi2: rsi(d.c, 2), sma5: sma(d.c, 5), ema200: ema(d.c, 200) };
    },
    entry(i, d) {
      if (!(d.rsi2[i] < th && d.c[i] > d.ema200[i]) || !(d.atr[i] > 0)) return null;
      const tpDist = Math.max(d.sma5[i] - d.c[i], 0.5 * d.atr[i]);
      return { stopDist: stopAtr * d.atr[i], tpDist, maxBars };
    },
  }),

  vuelta_vwap: ({ dist = 2, stopAtr = 1.5, maxBars = 32 }) => ({
    id: `vuelta_vwap_${dist}_s${stopAtr}`,
    label: `Vuelta al precio medio del día (VWAP), alejado ${dist} ATR`,
    description: 'Cuando el precio se aleja mucho por debajo del precio medio del día, se prevé que vuelva a él. El objetivo es ese precio medio.',
    prepare(candles) {
      const d = basics(candles);
      return { ...d, vwap: vwapDaily(candles) };
    },
    entry(i, d) {
      if (!(d.atr[i] > 0) || !(d.c[i] < d.vwap[i] - dist * d.atr[i]) || !(d.c[i] > d.o[i])) return null;
      return { stopDist: stopAtr * d.atr[i], tpDist: d.vwap[i] - d.c[i], maxBars };
    },
  }),

  // --- Ratio fijo ---
  // lados: 'compras' (solo compra), 'ventas' (solo vende en corto) o 'ambos'
  ruptura: ({ n = 20, rr = 3, stopAtr = 2, lados = 'compras', media = 200 }) => ({ // media: velas de la media que marca la tendencia (0 = sin filtro)
    id: `ruptura_${n}_rr${rr}_s${stopAtr}${lados === 'compras' ? '' : '_' + lados}`,
    label: lados === 'compras' ? `Ruptura de máximos de ${n} velas + tendencia (${rr}:1)` : lados === 'ventas' ? `Ruptura de mínimos de ${n} velas + tendencia bajista, en corto (${rr}:1)` : `Ruptura de máximos y mínimos de ${n} velas, comprando y vendiendo en corto (${rr}:1)`,
    description:
      lados === 'compras'
        ? 'Compra cuando el precio supera su máximo reciente, solo si va en tendencia alcista.'
        : lados === 'ventas'
          ? 'Vende en corto cuando el precio rompe su mínimo reciente, solo si va en tendencia bajista: gana si sigue cayendo.'
          : 'Compra cuando el precio supera su máximo reciente en tendencia alcista, y vende en corto cuando rompe su mínimo reciente en tendencia bajista.',
    rr,
    prepare(candles) {
      const d = basics(candles);
      const ema200 = ema(d.c, 200);
      return { ...d, hh: highestPrev(d.h, n), ll: lowestPrev(d.l, n), ema200, tend: media === 200 ? ema200 : media ? ema(d.c, media) : null };
    },
    entry(i, d) {
      if (!(d.atr[i] > 0)) return null;
      const s = { stopDist: stopAtr * d.atr[i], tpDist: rr * stopAtr * d.atr[i] };
      if (lados !== 'ventas' && d.c[i] > d.hh[i] && d.c[i - 1] <= d.hh[i - 1] && (!d.tend || d.c[i] > d.tend[i])) return { ...s, side: 'long' };
      if (lados !== 'compras' && d.c[i] < d.ll[i] && d.c[i - 1] >= d.ll[i - 1] && (!d.tend || d.c[i] < d.tend[i])) return { ...s, side: 'short' };
      return null;
    },
  }),

  envolvente: ({ rr = 3 }) => ({
    id: `envolvente_rr${rr}`,
    label: `Vela envolvente alcista + tendencia (${rr}:1)`,
    description: 'Una vela verde que se come entera a la roja anterior, en tendencia alcista.',
    prepare(candles) {
      const d = basics(candles);
      return { ...d, ema200: ema(d.c, 200) };
    },
    entry(i, d) {
      const ok = d.c[i - 1] < d.o[i - 1] && d.c[i] > d.o[i] && d.o[i] <= d.c[i - 1] && d.c[i] >= d.o[i - 1] && d.c[i] > d.ema200[i];
      if (!ok || !(d.atr[i] > 0)) return null;
      const s = Math.max(d.c[i] - Math.min(d.l[i], d.l[i - 1]), 0.5 * d.atr[i]);
      return { stopDist: s, tpDist: rr * s };
    },
  }),
};

// Todas las variantes que se van a probar
// make('rsi2', { th: 10 }) crea la estrategia y recuerda cómo se creó (para el simulador)
export const make = (family, params) => ({ ...families[family](params), family, params });

export const intradayCandidates = [
  ...[2, 2.5].flatMap((k) => [1, 1.5, 2].flatMap((stopAtr) => [false, true].map((trend) => make('rebote_bollinger', { k, stopAtr, trend })))),
  ...[5, 10].flatMap((th) => [1.5, 2, 3].map((stopAtr) => make('rsi2', { th, stopAtr }))),
  ...[1.5, 2, 3].flatMap((dist) => [1, 1.5, 2].map((stopAtr) => make('vuelta_vwap', { dist, stopAtr }))),
  ...[20, 48, 96].flatMap((n) => [2, 3].map((rr) => make('ruptura', { n, rr }))),
  ...[2, 3].map((rr) => make('envolvente', { rr })),
];
