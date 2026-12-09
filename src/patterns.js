// Estrategias basadas en patrones de velas, rangos y tendencia.
// Todas compran (no apuestan a la baja). La señal se mira al cierre de la vela i
// y se compra en la apertura de la siguiente.
// stopDist = a qué distancia del precio se pone la salida con pérdida.

import { sma, ema, rsi, atr, highestPrev } from './indicators.js';
import { strategies as baseStrategies } from './strategies.js';

const base = (candles) => {
  const o = candles.map((x) => x.o);
  const h = candles.map((x) => x.h);
  const l = candles.map((x) => x.l);
  const c = candles.map((x) => x.c);
  return { o, h, l, c, atr: atr(candles), ema200: ema(c, 200) };
};

// Stop debajo del patrón, pero nunca más pegado que media vela media (si no, cualquier ruido lo salta)
const patternStop = (ind, i, low) => {
  const d = ind.c[i] - low;
  const min = 0.5 * ind.atr[i];
  return ind.atr[i] > 0 ? Math.max(d, min) : null;
};
const upTrend = (ind, i) => ind.c[i] > ind.ema200[i];

const patterns = [
  {
    id: 'envolvente',
    label: 'Vela envolvente alcista',
    description: 'Una vela verde que "se come" entera a la vela roja anterior, con el precio en tendencia alcista. Salida con pérdida bajo el patrón.',
    prepare: base,
    entry(i, d) {
      const red = d.c[i - 1] < d.o[i - 1];
      const green = d.c[i] > d.o[i];
      const engulf = d.o[i] <= d.c[i - 1] && d.c[i] >= d.o[i - 1];
      if (!(red && green && engulf && upTrend(d, i))) return null;
      const s = patternStop(d, i, Math.min(d.l[i], d.l[i - 1]));
      return s ? { stopDist: s } : null;
    },
  },
  {
    id: 'martillo',
    label: 'Martillo (mecha larga abajo)',
    description: 'Tras unos días de bajada, una vela con una mecha larga por abajo: el precio cayó y los compradores lo subieron. Solo en tendencia alcista.',
    prepare: base,
    entry(i, d) {
      const range = d.h[i] - d.l[i];
      if (!(range > 0)) return null;
      const body = Math.abs(d.c[i] - d.o[i]);
      const lower = Math.min(d.o[i], d.c[i]) - d.l[i];
      const upper = d.h[i] - Math.max(d.o[i], d.c[i]);
      const hammer = lower >= 2 * body && lower >= 0.6 * range && upper <= 0.25 * range;
      let lowest = true;
      for (let k = 1; k <= 5; k++) if (d.l[i - k] < d.l[i]) lowest = false;
      if (!(hammer && lowest && upTrend(d, i))) return null;
      const s = patternStop(d, i, d.l[i]);
      return s ? { stopDist: s } : null;
    },
  },
  {
    id: 'vela_interior',
    label: 'Vela interior (pausa y ruptura)',
    description: 'Una vela pequeña que queda dentro de la anterior (el mercado se toma una pausa). Se compra cuando el precio rompe por arriba de esa vela madre.',
    prepare: base,
    entry(i, d) {
      const m = i - 2;
      const inside = d.h[i - 1] <= d.h[m] && d.l[i - 1] >= d.l[m];
      if (!(inside && d.c[i] > d.h[m] && upTrend(d, i))) return null;
      const s = patternStop(d, i, d.l[m]);
      return s ? { stopDist: s } : null;
    },
  },
  {
    id: 'nr7',
    label: 'Rango más estrecho de 7 velas (NR7)',
    description: 'La vela con el rango (máximo − mínimo) más pequeño de las últimas 7: el mercado está comprimido. Se compra cuando rompe por arriba.',
    prepare: base,
    entry(i, d) {
      const j = i - 1;
      const r = (k) => d.h[k] - d.l[k];
      for (let k = j - 6; k < j; k++) if (r(k) <= r(j)) return null;
      if (!(d.c[i] > d.h[j] && upTrend(d, i))) return null;
      const s = patternStop(d, i, d.l[j]);
      return s ? { stopDist: s } : null;
    },
  },
  {
    id: 'retroceso_media',
    label: 'Retroceso a la media de 20',
    description: 'En plena tendencia alcista, el precio baja a tocar su media de 20 velas y rebota hacia arriba.',
    prepare(candles) {
      const d = base(candles);
      return { ...d, ema20: ema(d.c, 20), ema50: ema(d.c, 50) };
    },
    entry(i, d) {
      const trend = d.ema50[i] > d.ema200[i] && d.c[i] > d.ema50[i];
      const touch = d.l[i] <= d.ema20[i] && d.c[i] > d.ema20[i] && d.c[i] > d.o[i];
      if (!(trend && touch) || !(d.atr[i] > 0)) return null;
      return { stopDist: 1.5 * d.atr[i] };
    },
  },
  {
    id: 'compresion_bollinger',
    label: 'Compresión y explosión (Bollinger)',
    description: 'Después de un periodo muy tranquilo (las bandas de Bollinger muy juntas), el precio sale disparado hacia arriba.',
    prepare(candles) {
      const d = base(candles);
      const mid = sma(d.c, 20);
      const up = new Array(d.c.length).fill(NaN);
      const bw = new Array(d.c.length).fill(NaN);
      for (let i = 19; i < d.c.length; i++) {
        let v = 0;
        for (let k = i - 19; k <= i; k++) v += (d.c[k] - mid[i]) ** 2;
        const sd = Math.sqrt(v / 20);
        up[i] = mid[i] + 2 * sd;
        bw[i] = (4 * sd) / mid[i];
      }
      return { ...d, up, bw };
    },
    entry(i, d) {
      if (i < 80 || !(d.atr[i] > 0)) return null;
      let min = Infinity;
      for (let k = i - 60; k < i; k++) min = Math.min(min, d.bw[k]);
      const squeezed = d.bw[i - 1] <= min * 1.1;
      if (!(squeezed && d.c[i] > d.up[i] && upTrend(d, i))) return null;
      return { stopDist: 2 * d.atr[i] };
    },
  },
  {
    id: 'tres_rojas',
    label: 'Tres velas rojas seguidas',
    description: 'En tendencia alcista, el precio cierra más abajo tres veces seguidas: se compra esperando el rebote.',
    prepare: base,
    entry(i, d) {
      const down3 = d.c[i] < d.c[i - 1] && d.c[i - 1] < d.c[i - 2] && d.c[i - 2] < d.c[i - 3];
      if (!(down3 && upTrend(d, i)) || !(d.atr[i] > 0)) return null;
      return { stopDist: 1.5 * d.atr[i] };
    },
  },
  {
    id: 'ruptura_55',
    label: 'Ruptura de máximos de 55 velas (tortugas)',
    description: 'La regla clásica de los "traders tortuga": comprar cuando el precio marca el máximo de las últimas 55 velas.',
    prepare(candles) {
      const d = base(candles);
      return { ...d, hh: highestPrev(d.h, 55) };
    },
    entry(i, d) {
      const fresh = d.c[i] > d.hh[i] && d.c[i - 1] <= d.hh[i - 1];
      if (!fresh || !(d.atr[i] > 0)) return null;
      return { stopDist: 2 * d.atr[i] };
    },
  },
];

// "Entrar al azar": la referencia. Si un patrón no gana a tirar una moneda, no sirve.
export function randomStrategy(seed, prob) {
  return {
    id: 'azar',
    label: 'Al azar (tirar una moneda)',
    description: 'Compra en momentos aleatorios, con las mismas salidas. Sirve para saber si un patrón aporta algo.',
    prepare(candles) {
      let s = seed >>> 0;
      const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
      return { atr: atr(candles), coin: candles.map(() => rnd() < prob) };
    },
    entry(i, d) {
      return d.coin[i] && d.atr[i] > 0 ? { stopDist: 2 * d.atr[i] } : null;
    },
  };
}

export const goldStrategies = [...baseStrategies, ...patterns];
