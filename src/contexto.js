// Información del "mundo" que no sale del precio de cada moneda:
//  - Índice de miedo y codicia del mercado cripto (alternative.me, diario desde 2018)
//  - VIX: el "índice del miedo" de la bolsa de EE. UU. (Yahoo Finance, diario)
// Las dos son gratis, sin cuenta, y tienen historia, así que se pueden probar con datos pasados.

import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const DAY = 864e5;
const FILE = path.join(ROOT, 'data', 'contexto.json');

async function fetchFng() {
  const json = await (await fetch('https://api.alternative.me/fng/?limit=0&format=json')).json();
  return json.data.map((d) => [Number(d.timestamp) * 1000, Number(d.value)]).sort((a, b) => a[0] - b[0]);
}

async function fetchVix() {
  const p1 = Math.floor(Date.parse('2018-01-01') / 1000);
  const p2 = Math.floor(Date.now() / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?interval=1d&period1=${p1}&period2=${p2}`;
  const json = await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })).json();
  const r = json.chart.result[0];
  const close = r.indicators.quote[0].close;
  return r.timestamp.map((s, i) => [s * 1000, close[i]]).filter((x) => x[1] != null);
}

export async function downloadContext() {
  const data = { fng: await fetchFng(), vix: await fetchVix(), updated: Date.now() };
  await fs.writeFile(FILE, JSON.stringify(data));
  return data;
}

// Devuelve una función ctxAt(t) con los valores conocidos en el momento t.
// Solo se usan datos de días ya terminados (el valor de ayer o anterior), para no mirar el futuro.
export function contextLookup(data) {
  const before = (series, t) => {
    const limit = Math.floor(t / DAY) * DAY; // inicio del día de t: solo valen días anteriores
    let lo = 0;
    let hi = series.length - 1;
    let ans = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (series[mid][0] < limit) {
        ans = series[mid][1];
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  };
  return (t) => ({ fng: before(data.fng, t), vix: before(data.vix, t) });
}

export async function loadContext() {
  try {
    return JSON.parse(await fs.readFile(FILE, 'utf8'));
  } catch {
    return { fng: [], vix: [] };
  }
}
