import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TF_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

export const dataFile = (symbol, tf) => path.join(ROOT, 'data', `${symbol}_${tf}.csv`);

// Agrupa velas en otras más largas (por ejemplo, 4 de 15m = 1 de 1h). Descarta la última si está incompleta.
export function resample(candles, fromTf, toTf) {
  const size = TF_MS[toTf] / TF_MS[fromTf];
  const out = [];
  let cur = null;
  let n = 0;
  for (const x of candles) {
    const bucket = Math.floor(x.t / TF_MS[toTf]) * TF_MS[toTf];
    if (!cur || cur.t !== bucket) {
      if (cur && n === size) out.push(cur);
      cur = { t: bucket, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v };
      n = 1;
    } else {
      cur.h = Math.max(cur.h, x.h);
      cur.l = Math.min(cur.l, x.l);
      cur.c = x.c;
      cur.v += x.v;
      n++;
    }
  }
  if (cur && n === size) out.push(cur);
  return out;
}

// Devuelve [{ t, o, h, l, c, v }] ordenadas por tiempo
export async function loadCandles(symbol, tf) {
  const text = await fs.readFile(dataFile(symbol, tf), 'utf8');
  const lines = text.trim().split('\n').slice(1);
  return lines.map((line) => {
    const [t, o, h, l, c, v] = line.split(',').map(Number);
    return { t, o, h, l, c, v };
  });
}
