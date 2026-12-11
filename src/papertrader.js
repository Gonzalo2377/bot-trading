// Cuenta de dinero ficticio que opera varios mercados a la vez con las mismas reglas que el backtest:
//  - señal al cierre de vela, compra en la apertura de la siguiente
//  - stop y objetivo; si una vela toca los dos, cuenta como stop
//  - riesgo fijo por operación, límite de pérdida diaria e interruptor de emergencia

const DAY = 864e5;

export class PaperTrader {
  // fundingPct: coste de mantener una venta en corto, por cada 8 horas (en futuros perpetuos se paga o se cobra cada 8 h)
  // maxOpen: máximo de compras abiertas a la vez; maxOpenShort: máximo de ventas en corto (por separado)
  constructor({ capital, feePct, slippagePct, riskPct, dailyLossLimitPct, killSwitchPct, strategy, maxOpen = Infinity, maxOpenShort = maxOpen, fundingPct = 0.0001, ddScale = null }) {
    // ddScale { step, cut, max }: por cada "step" de caída desde el máximo, arriesga un "cut" menos (hasta "max" escalones)
    Object.assign(this, { feePct, slippagePct, riskPct, dailyLossLimitPct, killSwitchPct, strategy, maxOpen, maxOpenShort, fundingPct, ddScale });
    this.startCapital = capital;
    this.cash = capital;
    this.positions = new Map(); // símbolo -> posición
    this.pending = new Map(); // símbolo -> señal a ejecutar en la próxima apertura
    this.prices = new Map(); // símbolo -> { price, t }
    this.trades = [];
    this.events = [];
    this.equityCurve = [];
    this.peak = capital;
    this.dayKey = null;
    this.dayStart = capital;
    this.dayBlocked = false;
    this.killed = false;
    this.now = 0;
  }

  // Lo que vale una posición a un precio: en compras, las monedas; en cortos, la garantía más/menos lo ganado
  value(p, price) {
    return p.side === 'short' ? p.qty * (2 * p.entry - price) : p.qty * price;
  }

  equity() {
    let e = this.cash;
    for (const [sym, p] of this.positions) e += this.value(p, this.prices.get(sym)?.price ?? p.entry);
    return e;
  }

  log(text, kind = 'info', d) { // d: datos de la operación, para los avisos del móvil
    this.events.unshift({ t: this.now, text, kind, ...(d && { d }) });
    if (this.events.length > 200) this.events.pop();
  }

  // Una actualización de vela de un mercado. candle = { t, o, h, l, c, closed }
  // signalAtClose: función que devuelve la señal de la estrategia cuando la vela cierra
  onCandle(sym, candle, signalAtClose) {
    this.now = Math.max(this.now, candle.t);
    const known = this.prices.get(sym);
    const isNewCandle = !known || candle.t !== known.candleT;
    this.prices.set(sym, { price: candle.c, t: candle.t, candleT: candle.t });
    this.rollDay(candle.t);

    // 1. Apertura de una vela nueva: ejecutar la compra pendiente
    if (isNewCandle && this.pending.has(sym)) {
      const sig = this.pending.get(sym);
      this.pending.delete(sym);
      this.open(sym, candle.o, candle.t, sig);
    }

    // 2. Stop / objetivo con el rango de la vela
    const p = this.positions.get(sym);
    if (p) {
      // Si la vela abrió ya más allá del stop/objetivo (hueco), se ejecuta a ese precio de apertura.
      // Si en una misma vela se tocan stop y objetivo, cuenta el stop (lo prudente).
      const short = p.side === 'short';
      if (short ? candle.h >= p.stop : candle.l <= p.stop) {
        this.close(sym, short ? Math.max(p.stop, candle.o) : Math.min(p.stop, candle.o), candle.t, p.stop === p.raw ? 'sin pérdida' : p.trailDist && (short ? p.stop < p.raw : p.stop > p.raw) ? 'stop que sigue al precio' : 'stop', true);
      } else {
        // Salida mixta: vende una parte al llegar a la primera meta y sube el stop a la entrada
        if (p.partialAt != null && !p.partialDone && (short ? candle.l <= p.partialAt : candle.h >= p.partialAt)) {
          this.closePart(sym, short ? Math.min(p.partialAt, candle.o) : Math.max(p.partialAt, candle.o), candle.t);
          p.stop = short ? Math.min(p.stop, p.raw) : Math.max(p.stop, p.raw);
        }
        if (p.beAt != null && (short ? candle.l <= p.beAt : candle.h >= p.beAt)) {
          p.beAt = null;
          p.stop = short ? Math.min(p.stop, p.raw) : Math.max(p.stop, p.raw);
        }
        if (p.tp != null && (short ? candle.l <= p.tp : candle.h >= p.tp)) this.close(sym, short ? Math.min(p.tp, candle.o) : Math.max(p.tp, candle.o), candle.t, 'objetivo', false);
      }
    }

    if (!candle.closed) return;

    // 3. Cierre de vela: límite de tiempo, riesgo y nuevas señales
    const q = this.positions.get(sym);
    if (q && q.maxBars && ++q.bars >= q.maxBars) this.close(sym, candle.c, candle.t, 'tiempo', true);
    // Stop que sigue al precio: se recalcula al cierre de cada vela y solo se mueve a favor
    if (q && q.trailDist && this.positions.has(sym)) {
      if (q.side === 'short') {
        q.best = Math.min(q.best, candle.l);
        q.stop = Math.min(q.stop, q.best + q.trailDist);
      } else {
        q.best = Math.max(q.best, candle.h);
        q.stop = Math.max(q.stop, q.best - q.trailDist);
      }
    }

    const eq = this.equity();
    this.peak = Math.max(this.peak, eq);
    this.maxDD = Math.max(this.maxDD || 0, 1 - eq / this.peak);
    if (!this.killed && eq <= this.peak * (1 - this.killSwitchPct)) {
      this.killed = true;
      this.log(`Interruptor de emergencia: el capital ha caído un ${Math.round(this.killSwitchPct * 100)} % desde su máximo. No se abren más operaciones.`, 'bad');
    }
    if (!this.dayBlocked && eq <= this.dayStart * (1 - this.dailyLossLimitPct)) {
      this.dayBlocked = true;
      this.log('Límite de pérdida diaria alcanzado: no se abren más operaciones hoy.', 'bad');
    }

    if (signalAtClose && this.canSignal(sym, 'long')) {
      const sig = signalAtClose();
      if (sig) this.pending.set(sym, sig);
    }
  }

  // ¿Se puede aceptar una señal nueva en este mercado ahora?
  canSignal(sym, side = 'long') {
    return !this.closeOnly && !this.positions.has(sym) && !this.pending.has(sym) && !this.killed && !this.dayBlocked && !this.isFull(side);
  }

  // ¿Están ocupados todos los huecos de este tipo de operación?
  isFull(side = 'long') {
    const same = (x) => (x.side || 'long') === side;
    const n = [...this.positions.values()].filter(same).length + [...this.pending.values()].filter(same).length;
    return n >= (side === 'short' ? this.maxOpenShort : this.maxOpen);
  }

  addSignal(sym, sig) {
    if (!this.canSignal(sym, sig.side)) return false;
    this.pending.set(sym, sig);
    return true;
  }

  rollDay(t) {
    const dk = Math.floor(t / DAY);
    if (dk !== this.dayKey) {
      this.dayKey = dk;
      this.dayStart = this.equity();
      this.dayBlocked = false;
    }
  }

  open(sym, rawPrice, t, sig) {
    const side = sig.side || 'long';
    const d = side === 'short' ? -1 : 1;
    const fill = rawPrice * (1 + d * this.slippagePct);
    const eq = this.equity();
    let qty = (eq * this.riskPct * (sig.riskMult ?? 1) * this.ddMult(eq)) / sig.stopDist; // riskMult: arriesgar menos en algunas operaciones (por ejemplo, los cortos)
    const maxQty = this.cash / (fill * (1 + this.feePct));
    if (maxQty <= 0) return this.log(`${sym}: señal ignorada, no queda dinero libre.`);
    qty = Math.min(qty, maxQty);
    const notional = qty * fill;
    const fee = notional * this.feePct;
    this.cash -= notional + fee;
    const tpDist = sig.tpDist ?? (this.strategy.rr || 3) * sig.stopDist;
const p = { sym, t, entry: fill, raw: rawPrice, qty, fee, side, stop: rawPrice - d * sig.stopDist, tp: rawPrice + d * tpDist, risk: qty * sig.stopDist, maxBars: sig.maxBars || null, bars: 0, why: sig.why || null, realized: 0 };
    // Tipos de salida: fija (objetivo), 'trail' (stop que sigue al precio, sin objetivo) o 'mixta' (vende una parte en la primera meta y deja correr el resto)
    const ex = sig.exit;
    if (ex?.beAt) p.beAt = rawPrice + d * ex.beAt * sig.stopDist;
    if (ex && (ex.type === 'trail' || ex.type === 'mixta')) {
      p.tp = null;
      p.best = rawPrice;
      p.trailDist = ex.k * ex.atr;
      if (ex.type === 'mixta') {
        p.partialAt = rawPrice + d * ex.partialR * sig.stopDist;
        p.partialFrac = ex.frac ?? 0.5;
      }
    }
    this.positions.set(sym, p);
    this.log(`${side === 'short' ? 'Venta en corto' : 'Compra'} ${sym} a ${fmt(fill)} · stop ${fmt(p.stop)} · objetivo ${p.tp == null ? 'deja correr la ganancia' : fmt(p.tp)} · arriesga ${p.risk.toFixed(2)} €${sig.why ? ' · ' + sig.why : ''}`, 'buy',
      { op: 'apertura', sym, side, entry: fill, stop: p.stop, tp: p.tp, coste: notional, pierde: p.risk + fee * 2, gana: p.tp == null ? null : qty * Math.abs(p.tp - fill) - fee * 2 });
  }

  // Cuánto se arriesga según la caída actual (1 = normal)
  ddMult(eq) {
    const s = this.ddScale;
    if (!s) return 1;
    const dd = 1 - eq / Math.max(this.peak, eq);
    return 1 - s.cut * Math.min(s.max, Math.floor(dd / s.step));
  }

  // Cierra una parte de la posición (orden limitada, sin deslizamiento)
  closePart(sym, rawPrice, t) {
    const p = this.positions.get(sym);
    const q = p.qty * p.partialFrac;
    const share = q / p.qty;
    const proceeds = p.side === 'short' ? q * (2 * p.entry - rawPrice) : q * rawPrice;
    const fee = q * rawPrice * this.feePct;
    const cost = q * p.entry + p.fee * share;
    this.cash += proceeds - fee;
    p.realized += proceeds - fee - cost;
    p.fee -= p.fee * share;
    p.qty -= q;
    p.partialDone = true;
    this.log(`${sym}: primera meta alcanzada, se cierra el ${Math.round(p.partialFrac * 100)} % (+${(proceeds - fee - cost).toFixed(2)} €). El resto sigue con el stop en la entrada.`, 'good');
  }

  close(sym, rawPrice, t, reason, market) {
    const p = this.positions.get(sym);
    const d = p.side === 'short' ? -1 : 1;
    const fill = market ? rawPrice * (1 - d * this.slippagePct) : rawPrice;
    const proceeds = this.value(p, fill);
    const fee = p.qty * fill * this.feePct;
    const funding = p.side === 'short' ? p.qty * p.entry * this.fundingPct * ((t - p.t) / (8 * 36e5)) : 0;
    this.cash += proceeds - fee - funding;
    const pnl = proceeds - fee - funding - (p.qty * p.entry + p.fee) + (p.realized || 0);
    this.positions.delete(sym);
    const trade = { side: p.side, sym, entryTime: p.t, exitTime: t, entry: p.entry, exit: fill, pnl, r: pnl / p.risk, reason, why: p.why };
    this.trades.unshift(trade);
    if (this.trades.length > 5000) this.trades.pop();
    const why = { stop: 'saltó el stop', objetivo: 'objetivo alcanzado', tiempo: 'cerrada por tiempo', 'sin pérdida': 'stop en la entrada', 'stop que sigue al precio': 'stop que seguía al precio' }[reason] || reason;
    this.log(`${p.side === 'short' ? 'Recompra (cierra el corto)' : 'Venta'} ${sym} a ${fmt(fill)} (${why}): ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} €`, pnl >= 0 ? 'good' : 'bad',
      { op: 'cierre', sym, side: p.side, entry: p.entry, exit: fill, entryTime: p.t, exitTime: t, pnl, reason, capital: this.equity(), inicio: this.startCapital });
  }

  // Guardar y recuperar el estado (para que el modo en directo sobreviva a un apagado)
  save() {
    const keys = ['startCapital', 'cash', 'trades', 'events', 'equityCurve', 'peak', 'maxDD', 'dayKey', 'dayStart', 'dayBlocked', 'killed', 'now', 'closeOnly'];
    const o = Object.fromEntries(keys.map((k) => [k, this[k]]));
    return { ...o, positions: [...this.positions], pending: [...this.pending], prices: [...this.prices] };
  }

  restore(o) {
    Object.assign(this, o, { positions: new Map(o.positions), pending: new Map(o.pending), prices: new Map(o.prices) });
  }

  sampleEquity() {
    this.equityCurve.push({ t: this.now, v: this.equity() });
    if (this.equityCurve.length > 3000) this.equityCurve = this.equityCurve.filter((_, i) => i % 2 === 0);
  }

  // Resumen de todas las operaciones cerradas (para el panel)
  stats() {
    const T = this.trades;
    const part = (f) => {
      const x = T.filter(f);
      const w = x.filter((t) => t.pnl > 0);
      return { n: x.length, pnl: x.reduce((a, t) => a + t.pnl, 0), wins: w.length };
    };
    const wins = T.filter((t) => t.pnl > 0), losses = T.filter((t) => t.pnl <= 0);
    const avg = (x) => (x.length ? x.reduce((a, t) => a + t.pnl, 0) / x.length : 0);
    let streak = 0;
    for (const t of T) { if (t.pnl <= 0) streak++; else break; }
    return {
      long: part((t) => (t.side || 'long') === 'long'),
      short: part((t) => t.side === 'short'),
      avgWin: avg(wins),
      avgLoss: avg(losses),
      best: T.reduce((b, t) => (!b || t.pnl > b.pnl ? t : b), null),
      worst: T.reduce((b, t) => (!b || t.pnl < b.pnl ? t : b), null),
      lossStreak: streak,
      // Las dos pruebas de salud que usan los analistas de bots de MetaTrader:
      // factor de beneficio (€ ganados por cada € perdido) y peor operación frente a la ganancia media
      pf: losses.length ? wins.reduce((a, t) => a + t.pnl, 0) / -losses.reduce((a, t) => a + t.pnl, 0) : null,
      fees: null,
    };
  }

  snapshot() {
    const today = Math.floor(this.now / DAY);
    const todays = this.trades.filter((t) => Math.floor(t.exitTime / DAY) === today);
    const wins = this.trades.filter((t) => t.pnl > 0).length;
    const days = this.trades.length ? Math.max(1, (this.now - this.trades[this.trades.length - 1].entryTime) / DAY) : 0;
    return {
      now: this.now,
      startCapital: this.startCapital,
      equity: this.equity(),
      cash: this.cash,
      todayPnl: this.equity() - this.dayStart,
      tradesTotal: this.trades.length,
      tradesToday: todays.length,
      tradesPerDay: days ? this.trades.length / days : 0,
      winRate: this.trades.length ? wins / this.trades.length : 0,
      killed: this.killed,
      dayBlocked: this.dayBlocked,
      positions: [...this.positions.values()].map((p) => {
        const price = this.prices.get(p.sym)?.price ?? p.entry;
        return { ...p, price, pnl: this.value(p, price) - p.qty * price * this.feePct - (p.qty * p.entry + p.fee) + (p.realized || 0) };
      }),
      pending: [...this.pending.keys()],
      prices: Object.fromEntries(this.prices),
      trades: this.trades.slice(0, 60),
      stats: this.stats(),
      events: this.events.slice(0, 60).map(({ d, ...e }) => e),
      curve: this.equityCurve,
    };
  }
}

function fmt(x) {
  return x >= 100 ? x.toFixed(2) : x >= 1 ? x.toFixed(4) : x.toFixed(6);
}
