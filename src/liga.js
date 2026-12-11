// LIGA DE BOTS: varias versiones del bot compiten con 1.000 € ficticios y precios que aún no han pasado.
// Es la prueba más limpia posible: las versiones se fijaron antes de empezar y nadie sabía qué iba a pasar.
// Por eso los ajustes están escritos aquí y NO se leen de config.js: si se cambia el bot, la liga no cambia.
// (No los toques con la liga en marcha: para probar otra idea, añade un bot nuevo con su propia fecha `desde`.)
import { config } from '../config.js';
import { TF_MS, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { ema } from './indicators.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';

const H = TF_MS['1h'], H4 = TF_MS['4h'];
const u = (l) => l.split(' ').map((x) => x + 'USDT');
const ACTUAL = u('BTC ETH SOL BNB XRP DOGE ADA AVAX LINK LTC DOT PAXG');
const CIEGAS = u('BTC ETH BNB SOL XRP DOGE ADA AVAX NEAR DOT TRX ATOM'); // las 12 más negociadas de 2022
const BASE = { monedas: ACTUAL, compra: { n: 96, rr: 3 }, corto: { gap: 10, rr: 2 }, riesgo: 0.005, maxCompras: 4, maxCortos: 6 };

export const BOTS = [
  { id: 'actual', nombre: 'Tu bot', que: 'El de siempre, agresividad 5' },
  { id: 'ciegas', nombre: 'Monedas a ciegas', que: 'Igual, con las 12 criptos más negociadas de 2022', monedas: CIEGAS },
  { id: 'sincortos', nombre: 'Solo compras', que: 'Sin ventas en corto', corto: null },
  { id: 'sinregla', nombre: 'Sin el 10 %', que: 'Vende en corto aunque la moneda no vaya peor que Bitcoin', corto: { gap: -1e6, rr: 2 } },
  { id: 'afinado', nombre: 'Afinado', que: 'Los ajustes que casi aprobaron: máximo de 18 días y mínimo de 5', compra: { n: 108, rr: 3 }, corto: { gap: 10, rr: 2, low: 30 } },
  { id: 'agresivo', nombre: 'Agresivo', que: 'Agresividad 7, como el del vídeo', riesgo: 0.007 },
  { id: 'mercado', nombre: 'Según el mercado', que: 'Arriesga más cuando la mayoría de monedas acompaña, y menos cuando no', segunMercado: true },
  { id: 'bitcoin', nombre: 'Comprar Bitcoin', que: 'Compra Bitcoin el primer día y no toca nada', quieto: ['BTCUSDT'] },
  { id: 'doce', nombre: 'Comprar las 12', que: 'Reparte el dinero entre las 12 monedas y no toca nada', quieto: ACTUAL },
];
export const MONEDAS_LIGA = [...new Set([...ACTUAL, ...CIEGAS])];

// bySym: moneda -> { sym, candles (1 h), byTime }. start: hora de salida. nuevoCerebro: función que da un cerebro como el del bot (o null)
export function jugarLiga({ bySym, start, ctxAt, nuevoCerebro, costs }) {
  const end = Math.max(...Object.values(bySym).map((m) => m.candles.at(-1).t));
  const c4 = {}, en4h = (s) => (c4[s] ||= resample(bySym[s].candles, '1h', '4h'));
  const out = [];
  for (const bot of BOTS) {
    const b = { ...BASE, ...bot };
    const lista = b.quieto || b.monedas;
    if (lista.some((s) => !bySym[s])) { console.log(`Liga: ${b.nombre} no juega esta pasada (faltan velas)`); continue; }
    const curve = [[start, 1000]];
    let dd = 0, pk = 1000, trades = [], abiertas = 0;
    const apunta = (t, v) => { pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); if ((t / H) % 4 === 0 || t === end + H) curve.push([t, +v.toFixed(2)]); };
    if (b.quieto) {
      const entra = lista.map((s) => { const m = bySym[s], i = m.byTime.get(start), p = i === undefined ? m.candles.at(-1).c : m.candles[i].o; return { m, qty: 1000 / lista.length / (p * (1 + costs.slippagePct) * (1 + costs.feePct)), p }; });
      for (let t = start; t <= end; t += H) apunta(t + H, entra.reduce((a, x) => { const i = x.m.byTime.get(t); if (i !== undefined) x.p = x.m.candles[i].c; return a + x.qty * x.p; }, 0));
      abiertas = lista.length;
    } else {
      let long = make('ruptura', b.compra), short = b.corto && makeShort('debil_vs_btc', b.corto);
      if (b.segunMercado) {
        const e = b.monedas.map((s) => { const c = en4h(s); return { c, e: ema(c.map((x) => x.c), 200), m: new Map(c.map((x, i) => [x.t, i])) }; });
        const suben = (t) => { let a = 0, n = 0; for (const x of e) { const i = x.m.get(t); if (i >= 200) { n++; if (x.c[i].c > x.e[i]) a++; } } return n ? a / n : 0.5; };
        const wrap = (st, compra) => ({ ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s ? { ...s, riskMult: (suben(c[i].t) > 0.5) === compra ? 1.5 : 0.5 } : null; } });
        long = wrap(long, true); short = wrap(short, false);
      }
      const trader = new PaperTrader({ capital: 1000, ...costs, riskPct: b.riesgo, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: config.simulator.killSwitchPct, strategy: long, maxOpen: b.maxCompras, maxOpenShort: b.maxCortos });
      const m4 = () => lista.map((s) => ({ sym: s, candles: en4h(s), byTime: new Map(en4h(s).map((x, i) => [x.t, i])) }));
      const step = makeStepper({ markets: lista.map((s) => ({ ...bySym[s] })), strategy: { ...long, entry: () => null }, trader, brain: nuevoCerebro?.() ?? null, ctxAt, tf: '1h', rules: { maxOpen: b.maxCompras, maxOpenShort: b.maxCortos, useBrain: 'auto' }, extra: [{ strategy: long, tf: '4h', markets: m4() }, ...(short ? [{ strategy: short, tf: '4h', markets: m4() }] : [])] });
      const first = Math.min(...lista.map((s) => bySym[s].candles[0].t));
      for (let t = first; t <= end; t += H) { step(t, t >= start); if (t >= start) apunta(t + H, trader.equity()); }
      trades = trader.trades; abiertas = trader.positions.size;
    }
    const k = Math.ceil(curve.length / 240); // como mucho ~240 puntos por bot
    out.push({ id: b.id, nombre: b.nombre, que: b.que, quieto: !!b.quieto, equity: curve.at(-1)[1], dd: +dd.toFixed(4), ops: trades.length, aciertos: trades.filter((x) => x.pnl > 0).length, abiertas, curve: curve.filter((_, i) => i % k === 0 || i === curve.length - 1) });
  }
  return { start, updated: Date.now(), bots: out };
}
