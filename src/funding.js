// La idea del artículo de X (Roan, «24/7 Autonomous Trader»): el "funding" de los futuros perpetuos como "flujo forzado".
// Cuando el funding está en un extremo, uno de los dos lados (compradores o vendedores en corto) está muy cargado y paga.
// Reglas decididas ANTES de mirar (la A es la del artículo, tal cual):
//   A. Compra si el funding está en su 5 % más alto de los últimos 90 días y el precio ha caído un 2 % en 4 h. Sale a las 24 h.
//   B. Compra si el funding está en su 5 % más bajo (muchos en corto pagando). Sale a las 24 h.
//   C. Vende en corto si el funding está en su 5 % más alto y el precio ha subido un 2 % en 4 h. Sale a las 24 h.
// Como pide el artículo: 70 % de los datos para mirar y 30 % sin tocar, costes en cada operación y la "nota t" por encima de 3.
//   node src/funding.js
import fs from 'node:fs/promises';
import { config } from '../config.js';
import { loadCandles, dataFile } from './candles.js';

const H = 36e5, DAY = 864e5;
const LISTA = [...new Set([...config.simulator.symbols, ...['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'NEAR', 'DOT', 'TRX', 'ATOM'].map((x) => x + 'USDT')])];
async function funding(sym) {
  const f = dataFile(sym, 'funding');
  let have = []; try { have = JSON.parse(await fs.readFile(f, 'utf8')); } catch {}
  let from = have.length ? have.at(-1)[0] + 1 : Date.parse('2019-09-01');
  while (from < Date.now() - 8 * H) {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${sym}&limit=1000&startTime=${from}`);
    if (!r.ok) break;
    const rows = await r.json(); if (!rows.length) break;
    for (const x of rows) have.push([x.fundingTime, +x.fundingRate]);
    if (rows.length < 1000) break;
    from = rows.at(-1).fundingTime + 1;
  }
  await fs.writeFile(f, JSON.stringify(have));
  return have;
}
const REGLAS = {
  'A. Funding muy alto + caída del 2 % → compra (la del artículo)': (p, alto, bajo, r4) => (alto && r4 <= -0.02 ? 1 : 0),
  'B. Funding muy bajo → compra': (p, alto, bajo) => (bajo ? 1 : 0),
  'C. Funding muy alto + subida del 2 % → corto': (p, alto, bajo, r4) => (alto && r4 >= 0.02 ? -1 : 0),
};
const res = Object.fromEntries(Object.keys(REGLAS).map((k) => [k, { mirar: [], examen: [] }]));
let corte = null;
for (const sym of LISTA) {
  const fr = await funding(sym); if (fr.length < 300) { console.log(`${sym}: sin funding suficiente`); continue; }
  const c = await loadCandles(sym, '1hlargo'), byT = new Map(c.map((x, i) => [x.t, i]));
  corte ??= c[0].t + 0.7 * (c.at(-1).t - c[0].t);
  let k = 0;
  const ocupado = Object.fromEntries(Object.keys(REGLAS).map((n) => [n, 0]));
  for (let i = 4; i < c.length - 25; i++) {
    const t = c[i].t + H; // cierre de la vela i
    while (k + 1 < fr.length && fr[k + 1][0] <= t) k++;
    if (fr[k][0] > t) continue;
    const win = []; for (let j = k; j >= 0 && fr[j][0] > t - 90 * DAY; j--) win.push(fr[j][1]);
    if (win.length < 200) continue;
    const s = [...win].sort((a, b) => a - b), q95 = s[Math.floor(0.95 * (s.length - 1))], q05 = s[Math.floor(0.05 * (s.length - 1))];
    const alto = fr[k][1] >= q95 && fr[k][1] > 0, bajo = fr[k][1] <= q05 && fr[k][1] < 0, r4 = c[i].c / c[i - 4].c - 1;
    for (const [n, regla] of Object.entries(REGLAS)) {
      if (i < ocupado[n]) continue;
      const d = regla(c[i], alto, bajo, r4); if (!d) continue;
      const e = c[i + 1].o, x = c[i + 24].c, coste = 2 * (config.simulator.costs.feePct + config.simulator.costs.slippagePct);
      const fund = d < 0 ? 0 : 0; // spot: sin funding al comprar; en corto (futuro) se COBRARÍA el funding alto: se ignora (a favor de la regla C)
      (t < corte ? res[n].mirar : res[n].examen).push(d * (x / e - 1) - coste + fund);
      ocupado[n] = i + 24;
    }
  }
}
const nota = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length, sd = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); return [m, (m / sd) * Math.sqrt(a.length)]; };
console.log(`\n${LISTA.length} monedas · 70 % para mirar hasta ${new Date(corte).toISOString().slice(0, 10)}, el resto sin tocar · coste ${(2 * (config.simulator.costs.feePct + config.simulator.costs.slippagePct) * 100).toFixed(2)} % ida y vuelta`);
for (const [n, r] of Object.entries(res)) {
  const f = (a) => { if (a.length < 2) return 'sin operaciones'; const [m, t] = nota(a); return `${a.length} op, media ${(m * 100).toFixed(2)} % por operación, nota t ${t.toFixed(1)}${t > 3 ? ' ✔' : ''}, aciertos ${Math.round((a.filter((x) => x > 0).length / a.length) * 100)} %`; };
  console.log(`  ${n}\n     mirar:  ${f(r.mirar)}\n     examen: ${f(r.examen)}`);
}
