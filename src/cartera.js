// Une todo para operar muchos mercados a la vez con un solo capital:
// estrategia + filtros de seguridad + cerebro + cuenta de dinero ficticio.
// Lo usan la investigación (mejorar.js), la repetición y el modo en directo del simulador.

import { TF_MS, loadCandles, resample, dataFile } from './candles.js';
import { sma, ema } from './indicators.js';
import { describeSignal } from './cerebro.js';
import fs from 'node:fs';

// Indicadores de la estrategia + los que usa el cerebro
export function prepare(strategy, candles, extra) {
  const ind = strategy.prepare(candles, extra);
  ind.volAvg = sma(candles.map((x) => x.v), 20);
  ind.ema200 ||= ema(candles.map((x) => x.c), 200);
  return ind;
}

// Carga los mercados con datos completos desde `start`. Devuelve también los descartados y por qué.
export async function loadUniverse(symbols, tf, start) {
  const from = Date.parse(start + 'T00:00:00Z');
  const markets = [];
  const dropped = [];
  for (const sym of symbols) {
    let candles;
    if (fs.existsSync(dataFile(sym, tf))) candles = await loadCandles(sym, tf);
    else if (fs.existsSync(dataFile(sym, '15m'))) candles = resample(await loadCandles(sym, '15m'), '15m', tf);
    else {
      dropped.push({ sym, why: 'sin datos' });
      continue;
    }
    candles = candles.filter((c) => c.t >= from);
    if (!candles.length || candles[0].t > from + 7 * 864e5) {
      dropped.push({ sym, why: 'empezó a cotizar más tarde' });
      continue;
    }
    if (candles.at(-1).t < Date.now() - 3 * 864e5) {
      dropped.push({ sym, why: 'ya no cotiza' });
      continue;
    }
    markets.push({ sym, candles, byTime: new Map(candles.map((c, i) => [c.t, i])) });
  }
  return { markets, dropped };
}

// Decide qué señales de una misma hora se convierten en compras.
// items: [{ sym, sig, features }]
export function decide({ items, trader, brain, rules, t }) {
  const cands = [];
  // useBrain: true = manda siempre; 'auto' = solo cuando ha demostrado que acierta; false = solo observa
  const brainRules = rules.useBrain === true || (rules.useBrain === 'auto' && !!brain?.trusted());
  for (const it of items) {
    // El cerebro opina de TODAS las señales y las sigue hasta el cierre, también las descartadas
    const ev = brain ? brain.evaluate(it.features) : { score: 0, take: true, ready: false, reasons: [] };
    brain?.track(it.sym, it.sig, it.features, t, ev);
    if (rules.btcFilter && it.sig.side !== 'short' && it.features.bitcoin === 'bajando') continue;
    if (rules.longGate && it.sig.side !== 'short' && !rules.longGate(t)) continue; // por ejemplo, Bitcoin bajo su media diaria
    if (rules.volFilter && it.features.volumen === 'bajo') continue;
    if (rules.ctxFilter && (it.features.sentimiento === 'miedo extremo' || it.features.bolsa === 'nerviosa')) continue;
    if (brainRules && !ev.take) {
      if (trader.canSignal(it.sym, it.sig.side)) trader.log(`${it.sym}: señal descartada por el cerebro (prevé ${fmtR(ev.score)} ${why(ev)})`, 'skip');
      continue;
    }
    cands.push({ ...it, ev });
  }
  if (brainRules) cands.sort((a, b) => b.ev.score - a.ev.score);
  for (const c of cands) {
    const sig = { ...c.sig, why: c.ev.ready ? `cerebro prevé ${fmtR(c.ev.score)}${brainRules ? '' : c.ev.take ? ' (la aprobaría)' : ' (la descartaría, pero aún no manda)'}` : null };
    const short = c.sig.side === 'short';
    const full = trader.isFull(c.sig.side);
    if (!trader.addSignal(c.sym, sig) && full && !trader.positions.has(c.sym) && !trader.killed && !trader.dayBlocked) {
      trader.log(`${c.sym}: señal de ${short ? 'venta' : 'compra'} sin hueco (ya hay ${short ? trader.maxOpenShort : trader.maxOpen} abiertas de ese tipo)`, 'skip');
    }
  }
}

const fmtR = (r) => `${r >= 0 ? '+' : ''}${r.toFixed(2).replace('.', ',')} R`;
const why = (ev) => (ev.reasons.length ? '· ' + ev.reasons.filter((p) => p.e < 0).map((p) => `${p.k}: ${p.v}`).join(', ') : '').trim();

// Recorre el histórico hora a hora. El cerebro aprende desde `from`; la cuenta solo opera desde `tradeFrom`.
// extra: { strategy, markets, tf } otra estrategia con velas más largas (por ejemplo, las ventas en 4h).
// Solo da señales cuando cierra su vela; los stops y objetivos se siguen revisando con las velas de `tf`.
export function makeStepper({ markets, strategy, trader, brain, rules, ctxAt, tf, extra }) {
  const btc = markets.find((m) => m.sym === 'BTCUSDT');
  for (const m of markets) m.ind = prepare(strategy, m.candles, { btc: btc?.candles, ctxAt });
  const extras = !extra ? [] : Array.isArray(extra) ? extra : [extra]; // puede haber varias (por ejemplo, compras en 1d y ventas en 4h)
  for (const x of extras) {
    const xBtc = x.markets.find((m) => m.sym === 'BTCUSDT');
    for (const m of x.markets) m.ind = prepare(x.strategy, m.candles, { btc: xBtc?.candles, ctxAt });
  }
  return (t, trading = true) => {
    // 1. Velas cerradas: la cuenta revisa stops/objetivos y el cerebro avanza sus seguimientos
    for (const m of markets) {
      const i = m.byTime.get(t);
      if (i === undefined) continue;
      m.i = i;
      if (trading) trader.onCandle(m.sym, { ...m.candles[i], closed: true });
      brain?.onCandle(m.sym, m.candles[i]);
    }
    // 2. Señales de esta hora
    const bi = btc?.byTime.get(t);
    const btcUp = bi === undefined ? null : btc.candles[bi].c > btc.ind.ema200[bi];
    const ctx = ctxAt ? ctxAt(t + TF_MS[tf]) : null; // datos de días ya cerrados en el momento de la señal
    const items = [];
    for (const m of markets) {
      const i = m.byTime.get(t);
      if (i === undefined || i < 201) continue;
      const sig = strategy.entry(i, m.ind, m.candles);
      if (!sig) continue;
      items.push({ sym: m.sym, sig, features: describeSignal({ sym: m.sym, candles: m.candles, ind: m.ind, i, btcUp, ctx, side: sig.side }) });
    }
    // 3. Si a la vez cierra una vela larga, sus señales también
    for (const x of extras) {
      if ((t + TF_MS[tf]) % TF_MS[x.tf] !== 0) continue;
      const tx = t + TF_MS[tf] - TF_MS[x.tf];
      for (const m of x.markets) {
        const i = m.byTime.get(tx);
        if (i === undefined || i < 201) continue;
        const sig = x.strategy.entry(i, m.ind, m.candles);
        if (sig) items.push({ sym: m.sym, sig, features: describeSignal({ sym: m.sym, candles: m.candles, ind: m.ind, i, btcUp, ctx, side: sig.side }) });
      }
    }
    if (trading) decide({ items, trader, brain, rules, t });
    else for (const it of items) brain?.track(it.sym, it.sig, it.features, t, brain.evaluate(it.features));
  };
}
