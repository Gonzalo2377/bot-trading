// Descarga precios diarios desde 2005 de los activos de src/activos.js (Yahoo Finance, sin cuenta).
//   node src/descargar_activos.js
import fs from 'node:fs/promises';
import { dataFile } from './candles.js';
import { GRUPOS } from './activos.js';

const p1 = Math.floor(Date.parse('2005-01-01') / 1000), p2 = Math.floor(Date.now() / 1000);
for (const id of Object.values(GRUPOS).flatMap((g) => Object.keys(g))) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(id)}?interval=1d&period1=${p1}&period2=${p2}`;
    const r = (await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })).json()).chart.result[0];
    const q = r.indicators.quote[0];
    const rows = [];
    for (let i = 0; i < r.timestamp.length - 1; i++) { // la última vela puede no haber cerrado
      const v = [q.open[i], q.high[i], q.low[i], q.close[i]];
      if (v.some((x) => x == null || !(x > 0))) continue;
      rows.push([Math.floor((r.timestamp[i] * 1000) / 864e5) * 864e5, ...v, q.volume[i] ?? 0].join(','));
    }
    await fs.writeFile(dataFile(id, '1d'), 'time,open,high,low,close,volume\n' + rows.join('\n') + '\n');
    console.log(`${id}: ${rows.length} días`);
  } catch (e) {
    console.log(`${id}: no se pudo descargar (${e.message})`);
  }
  await new Promise((r) => setTimeout(r, 300));
}
