// Descarga velas de 1 MINUTO de las criptomonedas más líquidas (las únicas donde tiene sentido operar tan rápido).
//
//   node src/descargar_1m.js            -> últimos 6 meses
//
// Son muchas velas (unas 260.000 por moneda), así que se piden varias a la vez.

import fs from 'node:fs/promises';
import { dataFile } from './candles.js';
import { config } from '../config.js';

const SCALP_SYMBOLS = config.scalp.symbols;
const MONTHS = 6;
const STEP = 6e4;

async function getJson(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

async function download(sym) {
  const now = Date.now();
  const start = Math.floor((now - MONTHS * 30.4 * 864e5) / 864e5) * 864e5;
  const starts = [];
  for (let t = start; t < now; t += 1000 * STEP) starts.push(t);
  const chunks = new Array(starts.length);
  let next = 0;
  const worker = async () => {
    while (next < starts.length) {
      const k = next++;
      const data = await getJson(`https://data-api.binance.vision/api/v3/klines?symbol=${sym}&interval=1m&limit=1000&startTime=${starts[k]}`);
      chunks[k] = data.filter((x) => x[6] < now && x[0] < starts[k] + 1000 * STEP).map((x) => [x[0], x[1], x[2], x[3], x[4], x[5]].join(','));
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const rows = chunks.flat();
  await fs.writeFile(dataFile(sym, '1m'), 'time,open,high,low,close,volume\n' + rows.join('\n') + '\n');
  return rows.length;
}

for (const sym of SCALP_SYMBOLS) {
  const n = await download(sym);
  console.log(`${sym} 1m: ${n} velas`);
}
