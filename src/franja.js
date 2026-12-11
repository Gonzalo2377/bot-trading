// La franja de "¿va como debería?": cómo suele ir la cuenta a los N días de empezar, según las pruebas.
// Se hace una cuenta seguida desde 2022 con las 12 monedas elegidas a ciegas (la prueba menos inflada) y, para cada plazo,
// se mira qué pasó empezando cada día posible. Se guarda en nube/franja.json y el bot de la nube lo enseña en el panel.
//   p5 = de cada 20 veces, 1 fue peor · p50 = lo del medio · p95 = de cada 20, 1 fue mejor
//   node src/franja.js
import { ROOT } from './candles.js';
import path from 'node:path';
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

const list = LISTS[1][1];
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const FROM = D('2022-01-01');
const PLAZOS = [0, 1, 2, 3, 5, 7, 10, 14, 21, 30, 45, 60, 90, 120, 180, 270, 365];
const out = { hecha: new Date().toISOString().slice(0, 10), dias: PLAZOS, niveles: {} };
for (let lv = 1; lv <= 10; lv++) {
  const markets = list.map((s) => idx(s, C1[s])), m4 = () => list.map((s) => idx(s, C4[s]));
  const trader = new PaperTrader({ capital: 1000, feePct: S.costs.feePct, slippagePct: S.costs.slippagePct, riskPct: lv / 1000, dailyLossLimitPct: config.dailyLossLimitPct, killSwitchPct: 1, strategy: long, maxOpen: S.rules.maxOpen, maxOpenShort: S.rules.maxOpenShort });
  const step = makeStepper({ markets, strategy: { ...long, entry: () => null }, trader, brain: null, ctxAt, tf: '1h', rules: S.rules, extra: [{ strategy: long, tf: '4h', markets: m4() }, { strategy: short, tf: '4h', markets: m4() }] });
  const end = Math.min(...markets.map((m) => m.candles.at(-1).t)), eq = [1000];
  for (let t = START; t <= end; t += H) { step(t, t >= FROM); if (t >= FROM && (t + H) % DAY === 0) eq.push(trader.equity()); }
  const q = (a, p) => a[Math.min(a.length - 1, Math.round(p * (a.length - 1)))];
  const b = { p5: [], p50: [], p95: [] };
  for (const n of PLAZOS) { const a = []; for (let i = 0; i + n < eq.length; i++) a.push(eq[i + n] / eq[i] - 1); a.sort((x, y) => x - y); for (const [k, p] of [['p5', 0.05], ['p50', 0.5], ['p95', 0.95]]) b[k].push(+q(a, p).toFixed(4)); }
  out.niveles[lv] = b;
  console.log('nivel ' + lv + ': ' + [7, 30, 90, 365].map((n) => { const k = PLAZOS.indexOf(n); return `${n} días ${(b.p5[k] * 100).toFixed(1)} / ${(b.p50[k] * 100).toFixed(1)} / ${(b.p95[k] * 100).toFixed(1)} %`; }).join(' · '));
}
await fs.writeFile(path.join(ROOT, 'nube', 'franja.json'), JSON.stringify(out) + '\n');
