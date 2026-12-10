// Ruptura de la primera vela (Opening Range Breakout, "ORB"): se marca el máximo y el mínimo de la primera
// vela (15 min o 1 h) tras la apertura de una sesión, y se entra si el precio rompe por arriba (compra) o por abajo (corto).
// Reglas decididas ANTES de mirar resultados:
//  - Sesiones: apertura de Nueva York (9:30 hora de NY), de Londres (8:00 hora de Londres) y medianoche UTC (Asia).
//  - Rango: la primera vela de 15 min, o la primera hora.
//  - Entrada: la primera vela de 15 min que CIERRA fuera del rango; se entra al abrir la siguiente. Una operación por sesión.
//  - Stop: el otro lado del rango. Salida: objetivo 2:1, o al terminar la sesión (8 h después de la apertura), lo que llegue antes.
//    Si en la misma vela se tocan stop y objetivo, cuenta como stop (lo peor).
//  - 5 € de riesgo por operación (0,5 % de 1.000 €), sin interés compuesto. Tamaño máximo 3.000 € (apalancamiento 3x).
//  - Costes realistas de Binance (0,09 % + 0,05 % por lado) y también con coste cero para ver si hay ventaja de fondo.
//  - Bolsa y oro de verdad (QQQ, SPY, GLD): velas de 1 h de Yahoo (solo hay 2 años), rango = la primera hora (9:30–10:30),
//    salida al cierre (16:00), costes 0,05 % + 0,03 % por lado.
//   node src/primera_vela.js
import { loadCandles, TF_MS } from './candles.js';

const M15 = TF_MS['15m'], H = TF_MS['1h'], DAY = 864e5;
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const RISK = 5, MAXN = 3000;

// Hora UTC de "hh:mm en tal zona" para el día dado (tiene en cuenta horario de verano)
function utcOf(day, tz, hh, mm) {
  const guess = day + (hh * 60 + mm) * 6e4;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return guess - (local - guess);
}
const SESSIONS = { 'Nueva York': (d) => utcOf(d, 'America/New_York', 9, 30), 'Londres': (d) => utcOf(d, 'Europe/London', 8, 0), 'Asia (00 UTC)': (d) => d };

function orb(candles, { open, rangeMs, step, sessionMs, cost, rr = 2, weekdaysOnly }) {
  const byT = new Map(candles.map((c, i) => [c.t, i]));
  const out = [];
  const first = Math.floor(candles[0].t / DAY) * DAY, last = candles.at(-1).t;
  for (let day = first; day < last; day += DAY) {
    const wd = new Date(day).getUTCDay();
    if (weekdaysOnly && (wd === 0 || wd === 6)) continue;
    const t0 = open(day);
    const i0 = byT.get(t0); if (i0 == null) continue;
    const nR = rangeMs / step;
    const rng = candles.slice(i0, i0 + nR);
    if (rng.length < nR || rng.at(-1).t !== t0 + rangeMs - step) continue;
    const hi = Math.max(...rng.map((c) => c.h)), lo = Math.min(...rng.map((c) => c.l));
    const end = t0 + sessionMs;
    let tr = null;
    for (let i = i0 + nR; i < candles.length && candles[i].t < end; i++) {
      const c = candles[i];
      if (!tr) {
        const side = c.c > hi ? 1 : c.c < lo ? -1 : 0;
        const nx = candles[i + 1];
        if (!side || !nx || nx.t >= end) continue;
        const entry = nx.o, stop = side > 0 ? lo : hi;
        const dist = (entry - stop) * side;
        if (dist <= 0) break; // abrió ya al otro lado del stop: no se opera
        const qty = Math.min(RISK / dist, MAXN / entry);
        tr = { t: nx.t, side, entry, stop, tp: entry + side * dist * rr, qty };
        continue;
      }
      if (c.t < tr.t) continue;
      const hitS = tr.side > 0 ? c.l <= tr.stop : c.h >= tr.stop, hitT = tr.side > 0 ? c.h >= tr.tp : c.l <= tr.tp;
      const lastBar = !candles[i + 1] || candles[i + 1].t >= end;
      if (hitS) tr.exit = tr.stop; else if (hitT) tr.exit = tr.tp; else if (lastBar) tr.exit = c.c;
      if (tr.exit != null) break;
    }
    if (tr && tr.exit != null) {
      const gross = (tr.exit - tr.entry) * tr.side * tr.qty;
      out.push({ t: tr.t, gross, net: gross - (tr.entry + tr.exit) * tr.qty * cost });
    }
  }
  return out;
}
const sum = (a, k) => a.reduce((x, y) => x + y[k], 0);
const eur = (x) => (x >= 0 ? '+' : '−') + Math.abs(Math.round(x)).toLocaleString('es-ES') + ' €';
const line = (trs) => PERIODS.map(([name, f, t]) => {
  const a = trs.filter((x) => x.t >= f && x.t < t);
  return `${name}: ${eur(sum(a, 'net')).padStart(7)} (sin costes ${eur(sum(a, 'gross')).padStart(6)}, ${String(a.length).padStart(4)} ops, aciertan ${Math.round((a.filter((x) => x.net > 0).length / (a.length || 1)) * 100)} %)`;
}).join('   ');

// ---------- Cripto y oro 24/7 (PAXG), velas de 15 min ----------
const CRYPTO = ['PAXGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'LTCUSDT', 'DOTUSDT'];
const c15 = {}; for (const s of CRYPTO) c15[s] = await loadCandles(s, '15m');
const costC = 0.0009 + 0.0005;
console.log('RUPTURA DE LA PRIMERA VELA · 5 € de riesgo por operación (los resultados son en €; empezando con 1.000 €)\n');
for (const [rname, rangeMs] of [['primera vela de 15 min', M15], ['primera hora', H]]) {
  for (const [sname, open] of Object.entries(SESSIONS)) {
    console.log(`${sname}, ${rname}:`);
    let all = [];
    for (const s of CRYPTO) {
      const trs = orb(c15[s], { open, rangeMs, step: M15, sessionMs: 8 * H, cost: costC, weekdaysOnly: s === 'PAXGUSDT' });
      if (s === 'PAXGUSDT') console.log(`    ${'Oro (PAXG)'.padEnd(18)} ${line(trs)}`);
      else all = all.concat(trs);
    }
    console.log(`    ${'11 criptos juntas'.padEnd(18)} ${line(all)}`);
  }
}

// ---------- Bolsa y oro de verdad, velas de 1 h (Yahoo, 2 años) ----------
console.log('\nBolsa y oro en su horario (primera hora 9:30–10:30 de NY, velas de 1 h, 2 últimos años):');
for (const [id, name] of [['QQQ', 'Nasdaq 100 (QQQ)'], ['SPY', 'S&P 500 (SPY)'], ['GLD', 'Oro (GLD)']]) {
  const r = (await (await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${id}?interval=1h&range=730d`, { headers: { 'User-Agent': 'Mozilla/5.0' } })).json()).chart.result[0];
  const q = r.indicators.quote[0];
  const cs = r.timestamp.map((t, i) => ({ t: t * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] })).filter((c) => c.o > 0 && c.c > 0 && c.h > 0 && c.l > 0);
  const trs = orb(cs, { open: SESSIONS['Nueva York'], rangeMs: H, step: H, sessionMs: 6.5 * H, cost: 0.0008, weekdaysOnly: true });
  console.log(`    ${name.padEnd(18)} ${line(trs)}   desde ${new Date(cs[0].t).toISOString().slice(0, 10)}`);
}
