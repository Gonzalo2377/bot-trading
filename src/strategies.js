// Estrategias. Solo compran (spot, sin apalancamiento ni cortos).
// entry(i) se evalúa al CIERRE de la vela i; si da señal, se compra en la apertura de la vela i+1.
// Devuelve { stopDist } = distancia del stop en precio, o null si no hay señal.

import { sma, ema, rsi, atr, highestPrev, crossUp, crossDown } from './indicators.js';

const closesOf = (candles) => candles.map((c) => c.c);

export const strategies = [
  {
    id: 'cruce_medias',
    label: 'Cruce de medias 20/50',
    description:
      'Compra cuando la media de 20 velas cruza hacia arriba la de 50. Stop a 2 ATR, objetivo según el ratio.',
    prepare(candles) {
      const c = closesOf(candles);
      return { fast: sma(c, 20), slow: sma(c, 50), atr: atr(candles) };
    },
    entry(i, ind) {
      if (!crossUp(ind.fast, ind.slow, i) || !(ind.atr[i] > 0)) return null;
      return { stopDist: 2 * ind.atr[i] };
    },
  },
  {
    id: 'ruptura',
    label: 'Ruptura de máximos + tendencia',
    description:
      'Compra cuando el precio rompe el máximo de las últimas 20 velas y está por encima de la media de 200 (tendencia alcista). Stop a 2 ATR.',
    prepare(candles) {
      const c = closesOf(candles);
      return { hh: highestPrev(candles.map((x) => x.h), 20), trend: ema(c, 200), atr: atr(candles), c };
    },
    entry(i, ind) {
      const { hh, trend, c } = ind;
      const fresh = c[i] > hh[i] && c[i - 1] <= hh[i - 1];
      if (!fresh || !(c[i] > trend[i]) || !(ind.atr[i] > 0)) return null;
      return { stopDist: 2 * ind.atr[i] };
    },
  },
  {
    id: 'rebote_rsi',
    label: 'Rebote RSI en tendencia alcista',
    description:
      'Con el precio por encima de la media de 200, compra cuando el RSI sale de sobreventa (vuelve a superar 30). Stop a 1,5 ATR.',
    prepare(candles) {
      const c = closesOf(candles);
      return { rsi: rsi(c, 14), trend: ema(c, 200), atr: atr(candles), c };
    },
    entry(i, ind) {
      const ok = ind.rsi[i - 1] < 30 && ind.rsi[i] >= 30 && ind.c[i] > ind.trend[i];
      if (!ok || !(ind.atr[i] > 0)) return null;
      return { stopDist: 1.5 * ind.atr[i] };
    },
  },
];

// Réplica de la estrategia del vídeo de Ray Fu: cruce 20/50, todo el capital dentro,
// sale cuando la media rápida cruza hacia abajo. Sin stop ni objetivo.
export const videoStrategy = {
  id: 'video_original',
  label: 'Vídeo 1 (cruce 20/50 sin stop)',
  description:
    'Como en el vídeo: entra con todo el capital al cruzar hacia arriba, sale al cruzar hacia abajo. Sin stop, sin gestión del riesgo.',
  sizing: 'all',
  prepare(candles) {
    const c = closesOf(candles);
    return { fast: sma(c, 20), slow: sma(c, 50) };
  },
  entry(i, ind) {
    return crossUp(ind.fast, ind.slow, i) ? { stopDist: null } : null;
  },
  exit(i, ind) {
    return crossDown(ind.fast, ind.slow, i);
  },
};
