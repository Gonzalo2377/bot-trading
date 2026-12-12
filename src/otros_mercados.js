// ¿Un bot que no sea de criptos? Ideas que tienen fama de funcionar en bolsa y materias primas, decididas ANTES de mirar:
//   1. Rebote en bolsa (RSI de 2 días, de Larry Connors, publicado en 2008): en los índices de bolsa, si en tendencia
//      alcista caen fuerte 1–3 días, comprar y vender en el rebote (como mucho 10 días). Solo los 8 fondos de bolsas.
//   2. Seguir la tendencia en todo (lo que hacen los fondos "trend following"): bolsas, metales, energía, agrícolas, bonos
//      y divisas; compra al romper máximos y vende en corto al romper mínimos, y deja correr con un stop que sigue al precio.
//   3. Lo mismo que el bot de criptos (ruptura de 20 días, objetivo 3:1), para comparar.
//   4. Momento mensual: cada mes, quedarse con los 3 fondos que más han subido en un año (si han subido; si no, liquidez).
//   Referencia: comprar las 8 bolsas a partes iguales y no tocar nada.
// Sin acciones de empresas sueltas: las de la lista son las que hoy sabemos que triunfaron (sesgo de supervivencia).
// Costes: 0,05 % de comisión + 0,03 % de deslizamiento por lado; mantener un corto, ~1 % al año.
//   node src/descargar_activos.js   (antes, para tener los precios)
//   node src/otros_mercados.js
import { config } from '../config.js';
import { loadCandles } from './candles.js';
import { make } from './intradia.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';
import { GRUPOS } from './activos.js';

const DAY = 864e5;
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2008–2015', D('2008-01-01'), D('2016-01-01')], ['2016–2022', D('2016-01-01'), D('2023-01-01')], ['2023–hoy', D('2023-01-01'), Date.now()]];
const ctxAt = contextLookup(await loadContext());
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const BOLSAS = Object.keys(GRUPOS['Bolsas']);
const TODO = Object.entries(GRUPOS).filter(([g]) => g !== 'Grandes empresas').flatMap(([, x]) => Object.keys(x));
const daily = {};
// Yahoo guarda algunos fondos a la hora de apertura (13:30 o 14:30 UTC) y otros a las 0:00: todos a las 0:00 del día, para que el bot los vea
for (const id of TODO) daily[id] = idx(id, (await loadCandles(id, '1d')).map((x) => ({ ...x, t: Math.floor(x.t / DAY) * DAY })));
const COSTE = 0.0008;

function bot(ids, st, salida, from, to) {
  const wrap = salida ? { ...st, entry: (i, d, c) => { const s = st.entry(i, d, c); return s && { ...s, exit: { ...salida, atr: s.stopDist / 2 } }; } } : st;
  const trader = new PaperTrader({ capital: 1000, feePct: 0.0005, slippagePct: 0.0003, riskPct: config.simulator.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: st, maxOpen: 6, maxOpenShort: 6, fundingPct: 0.01 / (365 * 3) });
  const markets = ids.map((id) => ({ ...daily[id] }));
  const step = makeStepper({ markets, strategy: wrap, trader, brain: null, ctxAt, tf: '1d', rules: { maxOpen: 6, maxOpenShort: 6 } });
  const curve = [];
  for (let t = Math.min(...markets.map((m) => m.candles[0].t)); t < to; t += DAY) { step(t, t >= from); if (t >= from) curve.push(trader.equity()); }
  return { fin: trader.equity(), curve, ops: trader.trades.length };
}
// Cierres diarios de cada fondo, por día
const closeAt = (id, t) => { const m = daily[id], i = m.byTime.get(t); return i === undefined ? null : m.candles[i].c; };
const dias = (from, to) => [...new Set(BOLSAS.flatMap((id) => daily[id].candles.map((x) => x.t)))].filter((t) => t >= from && t < to).sort((a, b) => a - b);
function quieto(ids, from, to) { // reparte 1.000 € el primer día entre los que ya existen y no toca nada
  const ds = dias(from, to), q = {};
  for (const id of ids) { const p = closeAt(id, ds[0]); if (p) q[id] = 1000 * (1 - COSTE) / p; }
  const n = Object.keys(q).length; for (const id in q) q[id] /= n;
  const last = {}, curve = ds.map((t) => Object.entries(q).reduce((a, [id, k]) => a + k * (last[id] = closeAt(id, t) ?? last[id]), 0));
  return { fin: curve.at(-1), curve, ops: n };
}
function momento(from, to) { // cada mes, los 3 que más subieron en 12 meses (solo si subieron)
  const ds = dias(from - 400 * DAY, to), hist = {};
  let cash = 1000, q = {}, mes = -1, ops = 0; const curve = [];
  const last = {};
  for (const t of ds) {
    for (const id of TODO) { const p = closeAt(id, t); if (p) { (hist[id] ||= []).push([t, p]); last[id] = p; } }
    if (t < from) continue;
    const m = new Date(t).getUTCMonth();
    if (m !== mes) {
      mes = m;
      const val = cash + Object.entries(q).reduce((a, [id, k]) => a + k * last[id], 0);
      const r = TODO.map((id) => { const h = hist[id] || [], a = h.findLast?.(([x]) => x <= t - 365 * DAY); return a && last[id] ? [id, last[id] / a[1] - 1] : null; }).filter((x) => x && x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const nuevo = Object.fromEntries(r.map(([id]) => [id, (val / 3) / last[id]]));
      let mov = 0;
      for (const id of new Set([...Object.keys(q), ...Object.keys(nuevo)])) mov += Math.abs(((nuevo[id] || 0) - (q[id] || 0)) * last[id]);
      ops += Object.keys(nuevo).filter((id) => !q[id]).length;
      q = nuevo; cash = val - Object.values(nuevo).reduce((a, k, j) => a + k * last[Object.keys(nuevo)[j]], 0) - mov * COSTE;
    }
    curve.push(cash + Object.entries(q).reduce((a, [id, k]) => a + k * last[id], 0));
  }
  return { fin: curve.at(-1), curve, ops };
}
const caida = (c) => { let pk = 0, dd = 0; for (const v of c) { pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); } return dd; };
const IDEAS = [
  ['Referencia: las 8 bolsas sin tocar', (f, t) => quieto(BOLSAS, f, t)],
  ['1. Rebote en bolsa (RSI 2 días)', (f, t) => bot(BOLSAS, make('rsi2', { th: 10, stopAtr: 3, maxBars: 10 }), null, f, t)],
  ['2. Tendencia en todo, 50 días', (f, t) => bot(TODO, make('ruptura', { n: 50, rr: 3, stopAtr: 2, lados: 'ambos' }), { type: 'trail', k: 3 }, f, t)],
  ['2. Tendencia en todo, 100 días', (f, t) => bot(TODO, make('ruptura', { n: 100, rr: 3, stopAtr: 2, lados: 'ambos' }), { type: 'trail', k: 3 }, f, t)],
  ['3. Como el de criptos (20 días, 3:1)', (f, t) => bot(TODO, make('ruptura', { n: 20, rr: 3, stopAtr: 2, lados: 'ambos' }), null, f, t)],
  ['4. Momento mensual (3 mejores)', (f, t) => momento(f, t)],
];
console.log('1.000 € acaban en... (peor caída) · operaciones');
for (const [n, fn] of IDEAS) {
  const out = PERIODS.map(([p, f, t]) => { const r = fn(f, t); return `${p}: ${Math.round(r.fin)} € (${Math.round(caida(r.curve) * 100)} %) ${r.ops} op`; });
  console.log('  ' + n.padEnd(40) + out.join(' · '));
}
