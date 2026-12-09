// Descarga velas históricas públicas (no hace falta cuenta ni API key):
//  - Cripto: Binance
//  - Acciones y oro: Yahoo Finance (precios diarios ajustados por splits)
// Guarda un CSV por mercado y temporalidad en data/. En cripto, si el archivo ya existe, solo añade lo nuevo.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { TF_MS, dataFile } from './candles.js';
import { downloadContext } from './contexto.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADER = 'time,open,high,low,close,volume\n';

async function getJson(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 5) throw e;
      await sleep(1000 * attempt);
    }
  }
}

async function lastSavedTime(file) {
  try {
    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
    return lines.length < 2 ? null : Number(lines[lines.length - 1].split(',')[0]);
  } catch {
    return null;
  }
}

async function downloadBinance(m, tf) {
  const file = dataFile(m.id, tf);
  const step = TF_MS[tf];
  const last = await lastSavedTime(file);
  let from = last ? last + step : Date.parse(m.start + 'T00:00:00Z');
  const now = Date.now();
  const rows = [];
  while (from < now) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${m.id}&interval=${tf}&limit=1000&startTime=${from}`;
    const data = await getJson(url);
    if (!data.length) break;
    for (const k of data) {
      if (k[6] >= now) continue; // solo velas cerradas
      rows.push([k[0], k[1], k[2], k[3], k[4], k[5]].join(','));
    }
    from = data[data.length - 1][0] + step;
    if (data.length < 1000) break;
    await sleep(120);
  }
  if (!last) await fs.writeFile(file, HEADER);
  if (rows.length) await fs.appendFile(file, rows.join('\n') + '\n');
  return rows.length;
}

async function downloadYahoo(m, tf) {
  if (tf !== '1d') throw new Error('Yahoo: solo se usa temporalidad diaria (1d)');
  const p1 = Math.floor(Date.parse(m.start + 'T00:00:00Z') / 1000);
  const p2 = Math.floor(Date.now() / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${m.id}?interval=1d&period1=${p1}&period2=${p2}`;
  const json = await getJson(url, { 'User-Agent': 'Mozilla/5.0' });
  const r = json.chart.result[0];
  const q = r.indicators.quote[0];
  const today = new Date().toISOString().slice(0, 10);
  const rows = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    const t = r.timestamp[i] * 1000;
    if (new Date(t).toISOString().slice(0, 10) === today) continue; // la vela de hoy aún no ha cerrado
    const vals = [q.open[i], q.high[i], q.low[i], q.close[i]];
    if (vals.some((v) => v == null)) continue;
    rows.push([t, ...vals, q.volume[i] ?? 0].join(','));
  }
  await fs.writeFile(dataFile(m.id, tf), HEADER + rows.join('\n') + '\n');
  return rows.length;
}

await fs.mkdir(path.dirname(dataFile('x', '1d')), { recursive: true });
const done = new Set();
for (const m of config.markets) {
  for (const tf of m.timeframes) {
    const n = m.source === 'binance' ? await downloadBinance(m, tf) : await downloadYahoo(m, tf);
    done.add(`${m.id}_${tf}`);
    console.log(`${m.name} (${m.id}) ${tf}: ${n} velas nuevas`);
  }
}

// Mercados de la búsqueda intradía y del simulador
const lists = [config.intraday, config.simulator, { ...config.simulator, symbols: config.simulator.research }];
for (const { symbols, timeframe, start } of lists) {
  for (const id of symbols) {
    if (done.has(`${id}_${timeframe}`)) continue;
    done.add(`${id}_${timeframe}`);
    try {
      const n = await downloadBinance({ id, start }, timeframe);
      console.log(`${id} ${timeframe}: ${n} velas nuevas`);
    } catch (e) {
      console.log(`${id} ${timeframe}: no se pudo descargar (${e.message})`);
    }
  }
}

// Miedo/codicia y VIX
const ctx = await downloadContext();
console.log(`Contexto: ${ctx.fng.length} días de miedo/codicia, ${ctx.vix.length} días de VIX`);
