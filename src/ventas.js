// Estrategias de VENTA EN CORTO (ganar cuando el precio cae). Ocho ideas distintas, cada una con variantes.
// Todas devuelven { side: 'short', stopDist, tpDist, maxBars? } y solo usan datos ya conocidos al cierre de la vela.
//
// prepare(candles, extra) recibe en extra:
//   btc: velas de Bitcoin (para comparar la fuerza de cada moneda con la de Bitcoin)
//   ctxAt: función con el miedo/codicia y el VIX de cada momento

import { sma, ema, rsi, atr, highestPrev, lowestPrev } from './indicators.js';

function base(candles) {
  const c = candles.map((x) => x.c);
  const v = candles.map((x) => x.v);
  return {
    c,
    o: candles.map((x) => x.o),
    h: candles.map((x) => x.h),
    l: candles.map((x) => x.l),
    v,
    atr: atr(candles),
    ema20: ema(c, 20),
    ema50: ema(c, 50),
    ema200: ema(c, 200),
    volAvg: sma(v, 20),
  };
}

function bollinger(c, n, k) {
  const mid = sma(c, n);
  const up = new Array(c.length).fill(NaN);
  for (let i = n - 1; i < c.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (c[j] - mid[i]) ** 2;
    up[i] = mid[i] + k * Math.sqrt(s / n);
  }
  return { mid, up };
}

// Tendencia bajista: precio bajo su media de 200 velas y la media de 50 también por debajo
const down = (d, i) => d.c[i] < d.ema200[i] && d.ema50[i] < d.ema200[i];
const short = (stopDist, tpDist, maxBars) => (stopDist > 0 && tpDist > 0 ? { side: 'short', stopDist, tpDist, maxBars } : null);

export const shortFamilies = {
  // 1. Ruptura de mínimos en tendencia bajista (la que ya falló, como referencia)
  ruptura_minimos: ({ n, rr }) => ({
    id: `ruptura_minimos_${n}_rr${rr}`,
    label: `Ruptura de mínimos de ${n} velas en tendencia bajista (${rr}:1)`,
    prepare: (cs) => {
      const d = base(cs);
      return { ...d, ll: lowestPrev(d.l, n) };
    },
    entry(i, d) {
      if (!down(d, i) || !(d.c[i] < d.ll[i] && d.c[i - 1] >= d.ll[i - 1])) return null;
      return short(2 * d.atr[i], rr * 2 * d.atr[i]);
    },
  }),

  // 2. Vender el rebote: en tendencia bajista, el precio rebota (RSI sube por encima de th) y se da la vuelta
  vender_rebote: ({ th, rr }) => ({
    id: `vender_rebote_rsi${th}_rr${rr}`,
    label: `Vender el rebote en tendencia bajista (RSI vuelve a bajar de ${th}, ${rr}:1)`,
    prepare: (cs) => {
      const d = base(cs);
      return { ...d, rsi: rsi(d.c, 14), hh10: highestPrev(d.h, 10) };
    },
    entry(i, d) {
      if (!down(d, i) || !(d.rsi[i - 1] >= th && d.rsi[i] < th)) return null;
      const stop = Math.max(d.hh10[i], d.h[i]) + 0.5 * d.atr[i] - d.c[i];
      return short(stop, rr * stop);
    },
  }),

  // 3. Sobrecompra en tendencia bajista: el precio sube demasiado rápido; se prevé que vuelva a su media (objetivo = la media)
  sobrecompra: ({ k, stopAtr }) => ({
    id: `sobrecompra_bb${k}_s${stopAtr}`,
    label: `Subida exagerada en tendencia bajista, objetivo vuelta a la media (${k}σ)`,
    prepare: (cs) => {
      const d = base(cs);
      return { ...d, ...bollinger(d.c, 20, k) };
    },
    entry(i, d) {
      if (!(d.c[i] < d.ema200[i]) || !(d.h[i] > d.up[i] && d.c[i] < d.o[i])) return null; // tocó la banda alta y cerró en rojo
      return short(stopAtr * d.atr[i], d.c[i] - d.mid[i], 24);
    },
  }),

  // 4. Trampa alcista: supera el máximo reciente pero cierra por debajo (los compradores fallan)
  trampa_alcista: ({ n, rr }) => ({
    id: `trampa_alcista_${n}_rr${rr}`,
    label: `Trampa alcista: rompe el máximo de ${n} velas y cierra por debajo (${rr}:1)`,
    prepare: (cs) => {
      const d = base(cs);
      return { ...d, hh: highestPrev(d.h, n) };
    },
    entry(i, d) {
      if (!(d.c[i] < d.ema200[i]) || !(d.h[i] > d.hh[i] && d.c[i] < d.hh[i] && d.c[i] < d.o[i])) return null;
      const stop = d.h[i] + 0.25 * d.atr[i] - d.c[i];
      return short(stop, rr * stop);
    },
  }),

  // 5. Vela roja grande con mucho volumen en tendencia bajista (venta fuerte que suele continuar)
  vela_roja_volumen: ({ body, rr }) => ({
    id: `vela_roja_vol_b${body}_rr${rr}`,
    label: `Vela roja grande (${body}× lo normal) con mucho volumen en tendencia bajista (${rr}:1)`,
    prepare: (cs) => base(cs),
    entry(i, d) {
      if (!down(d, i) || !(d.o[i] - d.c[i] > body * d.atr[i - 1] && d.v[i] > 2 * d.volAvg[i - 1])) return null;
      return short(2 * d.atr[i], rr * 2 * d.atr[i]);
    },
  }),

  // 6. La moneda más débil: Bitcoin cae, y esta moneda lo hace peor que Bitcoin en la última semana y rompe su mínimo del día
  // win = velas con las que se compara con Bitcoin, low = velas del mínimo que tiene que romper, stopAtr = distancia del stop
  debil_vs_btc: ({ gap, rr, win = 168, low = 24, stopAtr = 2 }) => ({
    id: `debil_vs_btc_${gap}_rr${rr}`,
    label: `Moneda más débil que Bitcoin (${gap} % peor en 7 días) con Bitcoin bajista (${rr}:1)`,
    prepare: (cs, extra) => {
      const d = base(cs);
      const btc = extra?.btc;
      const bc = btc ? btc.map((x) => x.c) : [];
      const bEma = ema(bc, 200);
      const bIdx = new Map((btc || []).map((x, j) => [x.t, j]));
      const ll = lowestPrev(d.l, low);
      const rel = cs.map((x, i) => {
        const j = bIdx.get(x.t);
        if (j === undefined || j < 200 || i < win || bIdx.get(cs[i - win].t) === undefined) return null;
        const j0 = bIdx.get(cs[i - win].t);
        return { btcDown: bc[j] < bEma[j], diff: (d.c[i] / d.c[i - win] - 1) - (bc[j] / bc[j0] - 1) };
      });
      return { ...d, ll, rel };
    },
    entry(i, d) {
      const r = d.rel[i];
      if (!r || !r.btcDown || !(r.diff < -gap / 100) || !(d.c[i] < d.ll[i] && d.c[i - 1] >= d.ll[i - 1])) return null;
      return short(stopAtr * d.atr[i], rr * stopAtr * d.atr[i]);
    },
  }),

  // 7. Cruce de la muerte: la media de 50 cruza hacia abajo la de 200
  cruce_muerte: ({ rr }) => ({
    id: `cruce_muerte_rr${rr}`,
    label: `Cruce de la muerte (media 50 cruza bajo la 200) (${rr}:1)`,
    prepare: (cs) => base(cs),
    entry(i, d) {
      if (!(d.ema50[i - 1] >= d.ema200[i - 1] && d.ema50[i] < d.ema200[i])) return null;
      return short(3 * d.atr[i], rr * 3 * d.atr[i]);
    },
  }),

  // 8. Euforia que se rompe: mercado en codicia y la moneda pierde su media de 50 con fuerza
  euforia_rota: ({ fng, rr }) => ({
    id: `euforia_rota_${fng}_rr${rr}`,
    label: `Mercado en codicia (≥ ${fng}) y la moneda pierde su media de 50 (${rr}:1)`,
    prepare: (cs, extra) => {
      const d = base(cs);
      const ctxAt = extra?.ctxAt;
      return { ...d, fng: cs.map((x) => (ctxAt ? ctxAt(x.t + 36e5).fng : null)) };
    },
    entry(i, d) {
      if (!(d.fng[i] >= fng) || !(d.c[i - 1] >= d.ema50[i - 1] && d.c[i] < d.ema50[i] && d.c[i] < d.o[i])) return null;
      return short(2 * d.atr[i], rr * 2 * d.atr[i]);
    },
  }),
};

export const makeShort = (family, params) => ({ ...shortFamilies[family](params), family, params });

export const shortCandidates = [
  ...[24, 48, 96].flatMap((n) => [2, 3].map((rr) => makeShort('ruptura_minimos', { n, rr }))),
  ...[55, 65].flatMap((th) => [1.5, 2, 3].map((rr) => makeShort('vender_rebote', { th, rr }))),
  ...[2, 2.5].flatMap((k) => [1.5, 2].map((stopAtr) => makeShort('sobrecompra', { k, stopAtr }))),
  ...[24, 48].flatMap((n) => [2, 3].map((rr) => makeShort('trampa_alcista', { n, rr }))),
  ...[1.5, 2.5].flatMap((body) => [2, 3].map((rr) => makeShort('vela_roja_volumen', { body, rr }))),
  ...[5, 10].flatMap((gap) => [2, 3].map((rr) => makeShort('debil_vs_btc', { gap, rr }))),
  ...[2, 3].map((rr) => makeShort('cruce_muerte', { rr })),
  ...[60, 75].flatMap((fng) => [2, 3].map((rr) => makeShort('euforia_rota', { fng, rr }))),
];
