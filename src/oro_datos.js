// Descarga todo el histórico de oro gratis que hay, para src/oro_bot.js:
//   - PAXG (oro en Binance, 24/7) por horas desde que existe (agosto de 2020) -> data/PAXGUSDT_oro1h.csv
//   - Futuro del oro de Nueva York (Yahoo, GC=F): diario desde 2000 -> data/GCF_1d.csv, por horas los últimos 2 años -> data/GCF_1h.csv
//   - Fondo de oro GLD, bonos ligados a la inflación TIP y dólar UUP, diarios (Yahoo) -> data/<id>_1d.csv
//   node src/oro_datos.js
import fs from 'node:fs/promises';
import { dataFile } from './candles.js';

const H = 36e5;
const save = (id, tf, rows) => fs.writeFile(dataFile(id, tf), 'time,open,high,low,close,volume\n' + rows.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v].join(',')).join('\n') + '\n');

async function binance(sym) {
  const out = [];
  let from = Date.parse('2020-01-01');
  while (from < Date.now() - H) {
    const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1h&limit=1000&startTime=${from}`);
    if (!r.ok) throw new Error(`${sym}: Binance responde ${r.status}`);
    const rows = await r.json();
    for (const k of rows) if (k[6] < Date.now()) out.push({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
    if (rows.length < 1000) break;
    from = rows.at(-1)[0] + H;
  }
  return out;
}
async function yahoo(id, q) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(id)}?${q}`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const res = (await r.json()).chart.result[0], k = res.indicators.quote[0];
  const day = q.includes('1d');
  return res.timestamp.map((t, i) => ({ t: day ? Math.floor(t / 86400) * 864e5 : t * 1000, o: k.open[i], h: k.high[i], l: k.low[i], c: k.close[i], v: k.volume[i] ?? 0 }))
    .filter((c) => c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && (day ? c.t < Math.floor(Date.now() / 864e5) * 864e5 : c.t < Date.now() - H));
}
const now = Math.floor(Date.now() / 1000);
const paxg = await binance('PAXGUSDT'); await save('PAXGUSDT', 'oro1h', paxg);
console.log(`PAXG por horas: ${paxg.length} velas desde ${new Date(paxg[0].t).toISOString().slice(0, 10)}`);
for (const [id, tf, q] of [['GC=F', '1d', `interval=1d&period1=946684800&period2=${now}`], ['GC=F', '1h', 'interval=1h&range=730d'], ['GLD', '1d', `interval=1d&period1=946684800&period2=${now}`], ['TIP', '1d', `interval=1d&period1=946684800&period2=${now}`], ['UUP', '1d', `interval=1d&period1=946684800&period2=${now}`]]) {
  const rows = await yahoo(id, q);
  await save(id === 'GC=F' ? 'GCF' : id, tf, rows);
  console.log(`${id} ${tf}: ${rows.length} velas desde ${new Date(rows[0].t).toISOString().slice(0, 10)} hasta ${new Date(rows.at(-1).t).toISOString().slice(0, 16)}`);
}
