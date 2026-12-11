// ¿Por qué espera el bot 4 horas para decidir? ¿Y si mirara cada hora?
// Mismas reglas y mismas velas de 4 h, cambiando solo CUÁNDO se miran:
//   - cada 4 h (lo de ahora), también empezando 1, 2 o 3 horas más tarde, para ver cuánto es casualidad del reloj
//   - cada 2 h y cada hora (con las últimas 4 horas completas en ese momento)
// Cambiar compensa solo si gana más y no cae más en los 3 periodos con las 2 listas.
//   node src/cada_hora.js
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { TF_MS, resample, loadCandles, dataFile } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { PaperTrader } from './papertrader.js';
import { makeStepper } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const DAY = 864e5, H = TF_MS['1h'], H4 = TF_MS['4h'];
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PERIODS = [['2022', D('2022-01-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
const LISTS = [['Las 12 de ahora', S.symbols], ['Las 12 más negociadas de 2022', ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')]];
const START = D('2021-09-01');

// Velas de 1 h desde septiembre de 2021 hasta ahora (se guardan en data/<moneda>_1hlargo.csv y se van completando)
async function longCandles(sym) {
  let have = [];
  try { have = await loadCandles(sym, '1hlargo'); } catch {}
  let from = have.length ? have.at(-1).t + H : START;
  while (from < Date.now() - H) {
    const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=1000&startTime=${from}`);
    if (!res.ok) throw new Error(`${sym}: Binance responde ${res.status}`);
    const rows = await res.json();
    for (const k of rows) if (k[6] < Date.now()) have.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
    if (rows.length < 1000) break;
    from = rows.at(-1)[0] + H;
  }
  await fs.writeFile(dataFile(sym, '1hlargo'), 'time,open,high,low,close,volume\n' + have.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v].join(',')).join('\n') + '\n');
  return have;
}
const idx = (sym, c) => ({ sym, candles: c, byTime: new Map(c.map((x, i) => [x.t, i])) });
const C1 = {}, C4 = {};
for (const s of new Set(LISTS.flatMap(([, l]) => l))) { C1[s] = await longCandles(s); C4[s] = resample(C1[s], '1h', '4h'); }
const gaps = Object.entries(C1).filter(([, c]) => c[0].t > START + 7 * DAY || c.at(-1).t < Date.now() - DAY);
if (gaps.length) console.log('AVISO, datos incompletos: ' + gaps.map(([s]) => s).join(', '));

const ctxAt = contextLookup(await loadContext());
const long = make(S.strategy.family, S.strategy.params);

const short = makeShort(S.short.strategy.family, S.short.strategy.params);
// La misma estrategia de 4 h, mirada en las horas que digan las fases (0 = la de ahora)
const horas = (st, fases) => ({
  ...st,
  prepare(candles, extra) {
    const d = st.prepare(candles, extra);
    d.ph = [];
    for (const p of fases) {
      const mueve = (cs) => resample(cs.map((x) => ({ ...x, t: x.t - p * H })), '1h', '4h').map((x) => ({ ...x, t: x.t + p * H }));
      const cs = mueve(candles);
      d.ph[p] = { cs, ind: st.prepare(cs, { ...extra, btc: extra?.btc && mueve(extra.btc) }), m: new Map(cs.map((x, i) => [x.t, i])) };
    }
    return d;
  },
  entry(i, d, c) {
    const fin = c[i].t + H, x = d.ph[(fin / H) % 4];
    const j = x?.m.get(fin - 4 * H);
    return j >= 201 ? st.entry(j, x.ind, x.cs) : null;
  },
});
const MODOS = [['Cada 4 h (ahora)', [0]], ['Cada 4 h, 1 hora después', [1]], ['Cada 4 h, 2 horas después', [2]], ['Cada 4 h, 3 horas después', [3]], ['Cada 2 h', [0, 2]], ['Cada hora', [0, 1, 2, 3]]];
for (const [nombre, list] of LISTS) {
  console.log('\n' + nombre + ': 1.000 € acaban en... (peor caída) · operaciones');
  for (const [modo, fases] of MODOS) {
    const L = horas(long, fases), V = horas(short, fases), out = [];
    for (const [p, from, to] of PERIODS) {
      const mk = () => list.map((s) => idx(s, C1[s].filter((x) => x.t < to)));
      const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: S.riskPct, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: S.killSwitchPct, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
      const markets = mk();
      const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: L, tf: '1h', markets: mk() }, { strategy: V, tf: '1h', markets: mk() }] });
      const end = Math.min(to, Math.max(...markets.map((m) => m.candles.at(-1).t)) + H);
      for (let t = from; t < end; t += H) step(t, true);
      out.push(`${p}: ${trader.equity().toFixed(0)} € (${((trader.maxDD || 0) * 100).toFixed(0)} %) ${trader.trades.length} op`);
    }
    console.log('  ' + modo.padEnd(26) + out.join(' · '));
  }
}
