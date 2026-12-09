// Motor de backtest vela a vela.
// Reglas para no engañarnos:
//  - La señal se calcula al cierre de una vela y se compra en la APERTURA de la siguiente.
//  - Si en una misma vela se tocan el stop y el objetivo, se asume que saltó el stop (lo peor).
//  - Si el precio abre por debajo del stop (hueco), se vende a ese precio peor, no al stop.
//  - Comisión en cada compra y venta, y deslizamiento en las órdenes a mercado.

const DAY = 864e5;

export function backtest(candles, ind, strategy, o) {
  const fee = o.feePct;
  const slip = o.slippagePct;
  let cash = o.capital;
  let pos = null;
  let pendingEntry = null;
  let pendingExit = false;
  const trades = [];
  const curve = [];
  let peak = o.capital;
  let maxDD = 0;
  let maxDDAbs = 0; // mayor pérdida en dinero desde el mejor momento
  let killTime = null;
  let dayKey = null;
  let dayStart = o.capital;
  let dayBlocked = false;
  let blockedDays = 0;
  let barsInMarket = 0;

  const equityAt = (price) => cash + (pos ? pos.qty * price : 0);

  function closePos(rawPrice, t, reason, market) {
    const fill = market ? rawPrice * (1 - slip) : rawPrice; // el objetivo es orden limitada: sin deslizamiento
    const proceeds = pos.qty * fill;
    const exitFee = proceeds * fee;
    cash += proceeds - exitFee;
    const cost = pos.qty * pos.fill + pos.entryFee;
    const pnl = proceeds - exitFee - cost;
    const gross = pos.qty * (rawPrice - pos.rawEntry);
    const notional = pos.qty * pos.fill;
    trades.push({
      entryTime: pos.t,
      exitTime: t,
      entry: pos.fill,
      exit: fill,
      pnl,
      grossPct: gross / notional,
      costPct: (gross - pnl) / notional,
      r: pos.risk ? pnl / pos.risk : null,
      reason,
    });
    pos = null;
  }

  for (let i = o.from; i < o.to; i++) {
    const c = candles[i];

    // Cambio de día: guardar punto de la curva y reiniciar el límite de pérdida diaria
    const dk = Math.floor(c.t / DAY);
    if (dk !== dayKey) {
      if (dayKey !== null) curve.push({ t: candles[i - 1].t, v: equityAt(candles[i - 1].c) });
      dayKey = dk;
      dayStart = equityAt(c.o);
      dayBlocked = false;
    }

    // Apertura de la vela: ejecutar órdenes pendientes
    if (pendingExit && pos) closePos(c.o, c.t, 'señal', true);
    pendingExit = false;

    if (pendingEntry && !pos && !dayBlocked) {
      const rawEntry = c.o;
      const fillPx = rawEntry * (1 + slip);
      const sd = pendingEntry.stopDist;
      const maxQty = cash / (fillPx * (1 + fee)); // sin apalancamiento: nunca más que el dinero disponible
      let qty;
      if (strategy.sizing === 'all' || !sd) qty = maxQty;
      else qty = Math.min((cash * o.riskPct) / sd, maxQty);
      const notional = qty * fillPx;
      const entryFee = notional * fee;
      cash -= notional + entryFee;
      pos = {
        t: c.t,
        rawEntry,
        fill: fillPx,
        qty,
        entryFee,
        stop: sd ? rawEntry - sd : null,
        // Objetivo: el que diga la estrategia (previsión) o, si no, ratio fijo sobre el stop
        tp: pendingEntry.tpDist ? rawEntry + pendingEntry.tpDist : sd && o.rr ? rawEntry + o.rr * sd : null,
        risk: sd ? qty * sd : null,
        maxBars: pendingEntry.maxBars || null, // cierre por tiempo si no toca ni stop ni objetivo
        bars: 0,
      };
    }
    pendingEntry = null;

    // Durante la vela: stop y objetivo
    if (pos && pos.stop !== null) {
      if (c.l <= pos.stop) closePos(Math.min(c.o, pos.stop), c.t, 'stop', true);
      else if (pos.tp !== null && c.h >= pos.tp) closePos(Math.max(c.o, pos.tp), c.t, 'objetivo', false);
    }
    if (pos && pos.maxBars && ++pos.bars >= pos.maxBars) closePos(c.c, c.t, 'tiempo', true);
    if (pos) barsInMarket++;

    // Cierre de la vela: medir capital, caída y límite diario
    const eq = equityAt(c.c);
    if (eq > peak) peak = eq;
    const dd = 1 - eq / peak;
    if (dd > maxDD) maxDD = dd;
    if (peak - eq > maxDDAbs) maxDDAbs = peak - eq;
    if (killTime === null && dd >= o.killDD) killTime = c.t;
    if (!dayBlocked && eq <= dayStart * (1 - o.dailyLossLimitPct)) {
      dayBlocked = true;
      blockedDays++;
    }

    // Señales para la próxima vela
    if (i < o.to - 1) {
      if (pos && strategy.exit && strategy.exit(i, ind)) pendingExit = true;
      else if (!pos && !dayBlocked) pendingEntry = strategy.entry(i, ind);
    }
  }

  const last = candles[o.to - 1];
  if (pos) closePos(last.c, last.t, 'fin', true);
  curve.push({ t: last.t, v: cash });

  return { trades, curve, finalEquity: cash, maxDD, maxDDAbs, killTime, blockedDays, exposure: barsInMarket / (o.to - o.from) };
}

// Comprar al principio y no hacer nada más (la referencia que hay que batir)
export function buyHold(candles, o) {
  const fee = o.feePct;
  const slip = o.slippagePct;
  const fill = candles[o.from].o * (1 + slip);
  const qty = o.capital / (fill * (1 + fee));
  let peak = o.capital;
  let maxDD = 0;
  let maxDDAbs = 0;
  const curve = [];
  let dayKey = null;
  for (let i = o.from; i < o.to; i++) {
    const c = candles[i];
    const dk = Math.floor(c.t / DAY);
    if (dk !== dayKey && dayKey !== null) curve.push({ t: candles[i - 1].t, v: qty * candles[i - 1].c });
    dayKey = dk;
    const eq = qty * c.c;
    if (eq > peak) peak = eq;
    maxDD = Math.max(maxDD, 1 - eq / peak);
    maxDDAbs = Math.max(maxDDAbs, peak - eq);
  }
  const last = candles[o.to - 1];
  const finalEquity = qty * last.c * (1 - slip) * (1 - fee);
  curve.push({ t: last.t, v: finalEquity });
  return { finalEquity, maxDD, maxDDAbs, curve };
}

export function summarize(res, o, candles) {
  const tr = res.trades;
  const wins = tr.filter((t) => t.pnl > 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -tr.filter((t) => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0);
  const rs = tr.filter((t) => t.r !== null).map((t) => t.r);
  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const years = (candles[o.to - 1].t - candles[o.from].t) / (365.25 * 864e5);
  const ret = res.finalEquity / o.capital;
  return {
    trades: tr.length,
    tradesPerMonth: tr.length / (years * 12),
    winRate: tr.length ? wins.length / tr.length : 0,
    returnPct: ret - 1,
    cagr: years > 0 ? Math.pow(ret, 1 / years) - 1 : 0,
    maxDD: res.maxDD,
    maxDDAbs: res.maxDDAbs,
    finalEquity: res.finalEquity,
    years,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0,
    avgR: mean(rs),
    avgGrossPct: mean(tr.map((t) => t.grossPct)),
    avgCostPct: mean(tr.map((t) => t.costPct)),
    exposure: res.exposure ?? 1,
    killTime: res.killTime ?? null,
    blockedDays: res.blockedDays ?? 0,
  };
}
