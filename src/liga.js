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
  // 15 dic: sin límite de abiertas (las 12 a la vez, compras y cortos), a petición. En el pasado salía peor: gana menos y cae más
  { id: 'sinregla', nombre: 'Sin el 10 %', que: 'Vende en corto aunque la moneda no vaya peor que Bitcoin, y puede tener las 12 abiertas a la vez', corto: { gap: -1e6, rr: 2 }, maxCompras: 12, maxCortos: 12 },
  { id: 'afinado', nombre: 'Afinado', que: 'Los ajustes que casi aprobaron: máximo de 18 días y mínimo de 5', compra: { n: 108, rr: 3 }, corto: { gap: 10, rr: 2, low: 30 } },
  { id: 'agresivo', nombre: 'Agresivo', que: 'Agresividad 7, como el del vídeo', riesgo: 0.007 },
  { id: 'mercado', nombre: 'Según el mercado', que: 'Arriesga más cuando la mayoría de monedas acompaña, y menos cuando no', segunMercado: true },
  // Añadidos el 12 dic: mismas entradas que «Tu bot», otra forma de salir (en el pasado ninguna mejoró lo de ahora: ver src/salidas.js)
  { id: 'asegura', nombre: 'Asegura', que: 'Sube el stop a la entrada cuando ya gana lo mismo que arriesga', salida: { beAt: 1 } },
  { id: 'sigue', nombre: 'Deja correr', que: 'Sin objetivo: el stop va siguiendo al precio', salida: { type: 'trail', k: 3 } },
  { id: 'prisa', nombre: 'Con prisa', que: 'Cierra cada operación a los 3 días como mucho', salida: { dias: 3 } },
  { id: 'bitcoin', nombre: 'Comprar Bitcoin', que: 'Compra Bitcoin el primer día y no toca nada', quieto: ['BTCUSDT'] },
  { id: 'doce', nombre: 'Comprar las 12', que: 'Reparte el dinero entre las 12 monedas y no toca nada', quieto: ACTUAL },
];
export const MONEDAS_LIGA = [...new Set([...ACTUAL, ...CIEGAS])];

// bySym: moneda -> { sym, candles (1 h), byTime }. start: hora de salida. nuevoCerebro: función que da un cerebro como el del bot (o null)
export function jugarLiga({ bySym, start, ctxAt, nuevoCerebro, costs }) {
  const end = Math.max(...Object.values(bySym).map((m) => m.candles.at(-1).t));
  const c4 = {}, en4h = (s) => (c4[s] ||= resample(bySym[s].candles, '1h', '4h'));
  const out = [], vistas = []; // vistas: lo necesario para enseñar en el panel la cuenta y el radar de cada bot
  for (const bot of BOTS) {
    const b = { ...BASE, ...bot };
    const lista = b.quieto || b.monedas;
    if (lista.some((s) => !bySym[s])) { console.log(`Liga: ${b.nombre} no juega esta pasada (faltan velas)`); continue; }
    const curve = [[start, 1000]];
    let dd = 0, pk = 1000, trades = [], abiertas = 0, trader, radar = [], cerebro = null;
    const apunta = (t, v) => { pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); if ((t / H) % 4 === 0 || t === end + H) curve.push([t, +v.toFixed(2)]); };
    if (b.quieto) {
      // Cuenta sin stop, sin objetivo y sin límites: compra el primer día y se queda quieta
      trader = new PaperTrader({ capital: 1000, ...costs, riskPct: 0, dailyLossLimitPct: 9, killSwitchPct: 9, strategy: { rr: 3 } });
      trader.now = start;
      trader.cash = 0;
      for (const s of lista) {
        const m = bySym[s], i = m.byTime.get(start), entry = (i === undefined ? m.candles.at(-1).c : m.candles[i].o) * (1 + costs.slippagePct);
        const qty = 1000 / lista.length / (entry * (1 + costs.feePct));
        trader.positions.set(s, { sym: s, t: start, entry, raw: entry, qty, fee: qty * entry * costs.feePct, side: 'long', stop: 0, tp: null, risk: 0, bars: 0, realized: 0, hold: true });
      }
      trader.log(`Compra ${lista.length === 1 ? lista[0].replace('USDT', '') : 'las ' + lista.length + ' monedas'} y no toca nada más.`);
      trader.sampleEquity();
      for (let t = start; t <= end; t += H) {
        for (const s of lista) { const m = bySym[s], i = m.byTime.get(t); if (i !== undefined) trader.onCandle(s, { ...m.candles[i], closed: true }); }
        apunta(t + H, trader.equity());
        if ((t / H) % 4 === 0) trader.sampleEquity();
      }
      abiertas = lista.length;
    } else {
      let long = make('ruptura', b.compra), short = b.corto && makeShort('debil_vs_btc', b.corto);
      if (b.segunMercado) {
        const e = b.monedas.map((s) => { const c = en4h(s); return { c, e: ema(c.map((x) => x.c), 200), m: new Map(c.map((x, i) => [x.t, i])) }; });
        const suben = (t) => { let a = 0, n = 0; for (const x of e) { const i = x.m.get(t); if (i >= 200) { n++; if (x.c[i].c > x.e[i]) a++; } } return n ? a / n : 0.5; };
        const wrap = (st, compra) => ({ ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s ? { ...s, riskMult: (suben(c[i].t) > 0.5) === compra ? 1.5 : 0.5 } : null; } });
        long = wrap(long, true); short = wrap(short, false);
      }
      if (b.salida) {
        // Otra salida: límite de días (en velas de 1 h) y/o stop a la entrada o stop que sigue al precio (con el ATR de 4 h)
        const { dias, ...exit } = b.salida;
        const wrap = (st) => ({ ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s && { ...s, ...(dias && { maxBars: dias * 24 }), ...(Object.keys(exit).length && { exit: { ...exit, atr: s.stopDist / 2 } }) }; } });
        long = wrap(long); if (short) short = wrap(short);
      }
      trader = new PaperTrader({ capital: 1000, ...costs, riskPct: b.riesgo, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: config.simulator.killSwitchPct, strategy: long, maxOpen: b.maxCompras, maxOpenShort: b.maxCortos });
      const m4 = () => lista.map((s) => ({ sym: s, candles: en4h(s), byTime: new Map(en4h(s).map((x, i) => [x.t, i])) }));
      radar = [{ strategy: long, tf: '4h', markets: m4() }, ...(short ? [{ strategy: short, tf: '4h', markets: m4() }] : [])];
      cerebro = nuevoCerebro?.() ?? null;
      trader.now = start;
      trader.log('Empieza la liga con 1.000 € ficticios.');
      trader.sampleEquity();
      const step = makeStepper({ markets: lista.map((s) => ({ ...bySym[s] })), strategy: { ...long, entry: () => null }, trader, brain: cerebro, ctxAt, tf: '1h', rules: { maxOpen: b.maxCompras, maxOpenShort: b.maxCortos, useBrain: 'auto' }, extra: radar });
      const first = Math.min(...lista.map((s) => bySym[s].candles[0].t));
      for (let t = first; t <= end; t += H) { step(t, t >= start); if (t >= start) { apunta(t + H, trader.equity()); if ((t / H) % 4 === 0) trader.sampleEquity(); } }
      trades = trader.trades; abiertas = trader.positions.size;
    }
    for (const s of lista) { const u = bySym[s].candles.at(-1); if (!trader.prices.has(s)) trader.prices.set(s, { price: u.c, t: u.t, candleT: u.t }); }
    trader.now = Math.max(start, end + H);
    trader.sampleEquity();
    vistas.push({ bot: b, trader, lista, radar, cerebro });
    const k = Math.ceil(curve.length / 240); // como mucho ~240 puntos por bot
    out.push({ id: b.id, nombre: b.nombre, que: b.que, quieto: !!b.quieto, equity: curve.at(-1)[1], dd: +dd.toFixed(4), pk, cash: trader.cash, pos: [...trader.positions.values()].map((p) => ({ sym: p.sym, side: p.side, qty: p.qty, entry: p.entry })), ops: trades.length, aciertos: trades.filter((x) => x.pnl > 0).length, abiertas, curve: curve.filter((_, i) => i % k === 0 || i === curve.length - 1) });
  }
  return { liga: { start, updated: Date.now(), bots: out }, vistas };
}
