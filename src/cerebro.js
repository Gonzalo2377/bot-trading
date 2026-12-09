// El "cerebro": aprende de cada operación cerrada, gane o pierda.
//
// Cómo funciona, en sencillo:
//  1. Cada vez que la estrategia da una señal, el cerebro apunta en qué situación ocurrió
//     (qué moneda, si había mucho volumen, si Bitcoin iba bien, el miedo/codicia del mercado, el VIX…).
//  2. Sigue esa operación hasta que se cierra (de verdad o "en la sombra", si no se llegó a hacer)
//     y apunta cuánto se ganó o perdió en cada situación.
//  3. Ante una señal nueva, mira cómo salieron las señales parecidas y prevé el resultado.
//     Si prevé que se pierde, la descarta. Si hay varias a la vez y pocos huecos, elige las mejores.
//
// Detalles que evitan que se engañe a sí mismo:
//  - Solo aprende de operaciones ya cerradas (nunca del futuro).
//  - Necesita muchos casos antes de fiarse de una situación (con pocos casos su opinión cuenta poco).
//  - Lo reciente pesa más que lo antiguo (el mercado cambia), pero sin olvidar de golpe.
//  - También aprende de las señales que descartó, para darse cuenta si se equivocó al descartarlas.

const DAY = 864e5;

// Situación en el momento de la señal, en grupos fáciles de leer
export function describeSignal({ sym, candles, ind, i, btcUp, ctx, side = 'long' }) {
  const c = candles[i];
  const volAvg = ind.volAvg[i - 1];
  const vr = volAvg > 0 ? c.v / volAvg : 1;
  const stretch = ((side === 'short' ? -1 : 1) * (c.c - ind.ema200[i])) / ind.atr[i];
  const atrPct = (ind.atr[i] / c.c) * 100;
  const h = new Date(c.t + 36e5).getUTCHours(); // hora de cierre de la vela (UTC)
  const f = {
    lado: side === 'short' ? 'venta en corto' : 'compra',
    mercado: sym.replace('USDT', ''),
    volumen: vr < 1 ? 'bajo' : vr < 2 ? 'normal' : 'muy alto',
    bitcoin: btcUp == null ? null : btcUp ? 'subiendo' : 'bajando',
    distancia: stretch < 3 ? 'cerca de su media' : stretch < 8 ? 'algo alejado' : 'muy alejado',
    agitacion: atrPct < 0.6 ? 'tranquilo' : atrPct < 1.2 ? 'normal' : 'muy agitado',
    horario: h < 7 ? 'noche europea' : h < 13 ? 'mañana europea' : h < 21 ? 'tarde (abre EE. UU.)' : 'noche europea',
    sentimiento: ctx?.fng == null ? null : ctx.fng < 25 ? 'miedo extremo' : ctx.fng < 45 ? 'miedo' : ctx.fng <= 55 ? 'neutral' : ctx.fng <= 75 ? 'codicia' : 'codicia extrema',
    bolsa: ctx?.vix == null ? null : ctx.vix < 15 ? 'tranquila' : ctx.vix < 22 ? 'normal' : 'nerviosa',
  };
  for (const k of Object.keys(f)) if (f[k] == null) delete f[k];
  return f;
}

export const FEATURE_NAMES = {
  lado: 'Tipo de operación',
  mercado: 'Moneda',
  volumen: 'Volumen en la ruptura',
  bitcoin: 'Bitcoin',
  distancia: 'Precio respecto a su media',
  agitacion: 'Movimiento de la moneda',
  horario: 'Hora',
  sentimiento: 'Miedo/codicia cripto',
  bolsa: 'Bolsa de EE. UU. (VIX)',
};

export class Cerebro {
  constructor({ feePct, slippagePct, warmup = 150, prior = 40, minScore = 0, halfLife = 2000, fundingPct = 0.0001 } = {}) {
    Object.assign(this, { feePct, slippagePct, warmup, prior, minScore, fundingPct });
    this.decay = Math.pow(0.5, 1 / halfLife); // cada caso nuevo resta un poco de peso a los antiguos
    this.global = { n: 0, s: 0 };
    this.stats = {}; // "volumen=muy alto" -> { n, s }  (n = casos con peso, s = suma de resultados en R)
    this.open = new Map(); // símbolo -> operaciones en seguimiento
    this.learned = 0;
    this.lastLessons = [];
    // Examen del propio cerebro: cómo salieron las señales que aprobaba y las que habría descartado
    this.exam = { take: { n: 0, s: 0 }, skip: { n: 0, s: 0 } };
  }

  // Prevé el resultado (en R: 1 = lo que se arriesga) y explica por qué
  evaluate(features) {
    const g = this.global.n > 0 ? this.global.s / this.global.n : 0;
    const parts = [];
    let effect = 0;
    for (const [k, v] of Object.entries(features)) {
      const st = this.stats[`${k}=${v}`];
      if (!st) continue;
      const e = (st.s - st.n * g) / (st.n + this.prior); // diferencia con la media, prudente si hay pocos casos
      effect += e;
      parts.push({ k, v, e, n: st.n });
    }
    // Las situaciones se solapan (por ejemplo, "Bitcoin bajando" y "miedo"), así que se suman con cautela
    const score = g + 0.6 * effect;
    const ready = this.learned >= this.warmup;
    parts.sort((a, b) => Math.abs(b.e) - Math.abs(a.e));
    return { score, take: !ready || score > this.minScore, ready, reasons: parts.slice(0, 3) };
  }

  // ¿Se ha ganado el derecho a mandar? Solo si las señales que aprueba salen claramente mejor
  // que las que habría descartado, con muchos casos de cada tipo.
  trusted() {
    const { take, skip } = this.exam;
    if (take.n < 200 || skip.n < 200) return false;
    return take.s / take.n - skip.s / skip.n >= 0.15;
  }

  // Empieza a seguir una señal: entrará en la apertura de la vela siguiente
  track(sym, sig, features, t, ev) {
    if (!this.open.has(sym)) this.open.set(sym, []);
    this.open.get(sym).push({ sig, features, t, entry: null, verdict: ev?.ready ? (ev.take ? 'take' : 'skip') : null });
  }

  // Cada vela cerrada de un mercado: avanza las operaciones en seguimiento
  onCandle(sym, candle) {
    const list = this.open.get(sym);
    if (!list?.length) return;
    const keep = [];
    for (const v of list) {
      if (candle.t <= v.t) {
        keep.push(v);
        continue;
      }
      const d = v.sig.side === 'short' ? -1 : 1;
      if (v.entry == null) {
        v.entry = candle.o * (1 + d * this.slippagePct);
        v.entryT = candle.t;
        v.stop = candle.o - d * v.sig.stopDist;
        v.tp = candle.o + d * (v.sig.tpDist ?? 3 * v.sig.stopDist);
        v.bars = 0;
      }
      let exit = null;
      if (d > 0 ? candle.l <= v.stop : candle.h >= v.stop) exit = (d > 0 ? Math.min(v.stop, candle.o) : Math.max(v.stop, candle.o)) * (1 - d * this.slippagePct);
      else if (d > 0 ? candle.h >= v.tp : candle.l <= v.tp) exit = d > 0 ? Math.max(v.tp, candle.o) : Math.min(v.tp, candle.o);
      else if (v.sig.maxBars && ++v.bars >= v.sig.maxBars) exit = candle.c * (1 - d * this.slippagePct);
      if (exit == null) keep.push(v);
      else {
        const funding = d < 0 ? v.entry * this.fundingPct * ((candle.t - v.entryT) / (8 * 36e5)) : 0;
        const r = (d * (exit - v.entry) - this.feePct * (exit + v.entry) - funding) / v.sig.stopDist;
        if (v.verdict) {
          this.exam[v.verdict].n++;
          this.exam[v.verdict].s += r;
        }
        this.learn(sym, v.features, r, candle.t);
      }
    }
    this.open.set(sym, keep);
  }

  learn(sym, features, r, t) {
    const d = this.decay;
    this.global.n = this.global.n * d + 1;
    this.global.s = this.global.s * d + r;
    for (const st of Object.values(this.stats)) {
      st.n *= d;
      st.s *= d;
    }
    for (const [k, v] of Object.entries(features)) {
      const key = `${k}=${v}`;
      const st = (this.stats[key] ||= { n: 0, s: 0 });
      st.n += 1;
      st.s += r;
    }
    this.learned++;
    this.lastLessons.unshift({ t, sym, r });
    if (this.lastLessons.length > 20) this.lastLessons.pop();
  }

  // Resumen legible de lo aprendido: qué situaciones salen mejor y peor que la media
  summary() {
    const g = this.global.n > 0 ? this.global.s / this.global.n : 0;
    const rows = Object.entries(this.stats)
      .filter(([, st]) => st.n >= 15)
      .map(([key, st]) => {
        const [k, v] = key.split('=');
        return { k, name: FEATURE_NAMES[k] || k, v, n: Math.round(st.n), avg: st.s / st.n, effect: (st.s - st.n * g) / (st.n + this.prior) };
      });
    rows.sort((a, b) => b.effect - a.effect);
    const ex = (x) => ({ n: x.n, avg: x.n ? x.s / x.n : null });
    return { learned: this.learned, ready: this.learned >= this.warmup, warmup: this.warmup, avg: g, best: rows.slice(0, 6), worst: rows.slice(-6).reverse(), exam: { take: ex(this.exam.take), skip: ex(this.exam.skip) }, trusted: this.trusted() };
  }

  toJSON() {
    return { global: this.global, stats: this.stats, learned: this.learned, exam: this.exam };
  }

  load(saved) {
    Object.assign(this, { global: saved.global, stats: saved.stats, learned: saved.learned });
    if (saved.exam) this.exam = saved.exam;
  }
}

export { DAY };
