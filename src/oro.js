// Estudio del oro: todas las estrategias con ratio 3:1, comparadas con el azar y con comprar y guardar.
// Genera resultados/oro.html, explicado en euros.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { loadCandles, ROOT } from './candles.js';
import { goldStrategies, randomStrategy } from './patterns.js';
import { backtest, buyHold, summarize } from './backtest.js';

const RR = 3;
const RANDOM_TRIES = 25;
const base = {
  capital: config.initialCapital,
  feePct: config.feePct,
  slippagePct: config.slippagePct,
  riskPct: config.riskPerTradePct,
  dailyLossLimitPct: config.dailyLossLimitPct,
  killDD: config.killSwitchDrawdownPct,
  rr: RR,
};

const eur = (x) => Math.round(x).toLocaleString('es-ES') + ' €';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const year = (t) => new Date(t).getUTCFullYear();
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

const goldMarkets = config.markets.filter((m) => m.type === 'oro');
const sections = [];
const summary = [];

for (const m of goldMarkets) {
  for (const tf of m.timeframes) {
    const candles = await loadCandles(m.id, tf);
    const split = candles.findIndex((c) => c.t >= Date.parse(m.split + 'T00:00:00Z'));
    const P = { antes: { from: 1, to: split }, despues: { from: split, to: candles.length } };
    const range = (p) => `${year(candles[p.from].t)}–${year(candles[p.to - 1].t)}`;

    const rows = [];
    for (const s of goldStrategies) {
      const ind = s.prepare(candles);
      const row = { label: s.label, description: s.description };
      for (const [k, p] of Object.entries(P)) {
        const o = { ...base, ...p };
        row[k] = summarize(backtest(candles, ind, s, o), o, candles);
      }
      rows.push(row);
    }

    // Azar: mediana de varios intentos
    const rand = { label: 'Al azar (tirar una moneda)', description: 'Compra en momentos aleatorios con las mismas reglas de salida. Si un patrón no gana a esto, no sirve.', isRandom: true };
    for (const [k, p] of Object.entries(P)) {
      const runs = [];
      for (let seed = 1; seed <= RANDOM_TRIES; seed++) {
        const s = randomStrategy(seed * 7919, tf === '1d' ? 0.05 : 0.02);
        const o = { ...base, ...p };
        runs.push(summarize(backtest(candles, s.prepare(candles), s, o), o, candles));
      }
      const pick = runs.sort((a, b) => a.finalEquity - b.finalEquity)[Math.floor(runs.length / 2)];
      rand[k] = { ...pick, maxDDAbs: median(runs.map((r) => r.maxDDAbs)), tradesPerMonth: median(runs.map((r) => r.tradesPerMonth)), winRate: median(runs.map((r) => r.winRate)) };
    }

    const hold = { label: 'Comprar oro y guardarlo', description: 'Sin bot: comprar el primer día y no tocarlo.', isHold: true };
    for (const [k, p] of Object.entries(P)) {
      const o = { ...base, ...p };
      const r = buyHold(candles, o);
      hold[k] = { ...summarize({ ...r, trades: [] }, o, candles), tradesPerMonth: 0, winRate: NaN };
    }

    for (const r of rows) {
      r.approved =
        r.antes.trades >= 20 &&
        r.despues.trades >= 15 &&
        r.antes.finalEquity > rand.antes.finalEquity &&
        r.despues.finalEquity > rand.despues.finalEquity &&
        r.antes.finalEquity > base.capital &&
        r.despues.finalEquity > base.capital;
    }
    rows.sort((a, b) => (b.approved - a.approved) || b.despues.finalEquity - a.despues.finalEquity);

    sections.push({ m, tf, rows, rand, hold, range: { antes: range(P.antes), despues: range(P.despues) } });
    for (const r of rows) summary.push({ market: `${m.name} ${tf}`, ...r });
    console.log(`\n${m.name} ${tf}  (antes ${range(P.antes)}, después ${range(P.despues)})`);
    for (const r of [...rows, rand, hold])
      console.log(
        `${r.approved ? 'OK ' : '   '}${r.label.padEnd(44)} antes ${eur(r.antes.finalEquity).padStart(9)} | después ${eur(r.despues.finalEquity).padStart(9)}  peor bajón ${eur(r.despues.maxDDAbs).padStart(7)}  ops/año ${(r.despues.tradesPerMonth * 12).toFixed(1).padStart(5)}  aciertos ${Number.isFinite(r.despues.winRate) ? Math.round(r.despues.winRate * 100) + '%' : '-'}`
      );
  }
}

// ---------- Informe HTML ----------
const approved = summary.filter((r) => r.approved).sort((a, b) => b.despues.finalEquity - a.despues.finalEquity);
const best = approved[0];

const verdict = best
  ? `La mejor para el oro es <b>${esc(best.label)}</b> en ${esc(best.market)}. Con 1.000 € habrías acabado con <b>${eur(best.despues.finalEquity)}</b> en la etapa de prueba, y antes también ganó (${eur(best.antes.finalEquity)}). En su peor racha llegó a perder <b>${eur(best.despues.maxDDAbs)}</b> desde su mejor momento.`
  : 'Ninguna estrategia ha ganado al azar en las dos etapas. Con estas reglas, ningún patrón aporta nada en el oro.';

const winsText = (w) => (Number.isFinite(w) ? `${Math.round(w * 10)} de cada 10` : '—');
const rowHtml = (r) => `<tr class="${r.approved ? 'ok' : r.isRandom || r.isHold ? 'ref' : ''}">
  <td><b>${esc(r.label)}</b><div class="desc">${esc(r.description)}</div></td>
  <td class="${r.antes.finalEquity >= 1000 ? 'pos' : 'neg'}">${eur(r.antes.finalEquity)}</td>
  <td class="${r.despues.finalEquity >= 1000 ? 'pos' : 'neg'}"><b>${eur(r.despues.finalEquity)}</b></td>
  <td>−${eur(r.despues.maxDDAbs)}</td>
  <td>${r.isHold ? '—' : Math.round(r.despues.tradesPerMonth * 12)}</td>
  <td>${winsText(r.despues.winRate)}</td>
  <td>${r.isRandom || r.isHold ? '<span class="tag">referencia</span>' : r.approved ? '<span class="tag yes">Aprobada</span>' : '<span class="tag no">No</span>'}</td></tr>`;

const sectionHtml = (s) => `<h2>${esc(s.m.name)} · velas de ${s.tf === '1d' ? '1 día' : s.tf === '4h' ? '4 horas' : '1 hora'}</h2>
<div class="scroll"><table>
<tr><th>Estrategia</th><th>1.000 € se convierten en…<br><small>etapa de entrenamiento ${s.range.antes}</small></th><th>1.000 € se convierten en…<br><small>etapa de prueba ${s.range.despues}</small></th><th>Peor racha<br><small>en la prueba</small></th><th>Operaciones<br><small>al año</small></th><th>Acierta</th><th></th></tr>
${s.rows.map(rowHtml).join('')}
${rowHtml(s.rand)}
${rowHtml(s.hold)}
</table></div>`;

const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Estudio del oro · operaciones 3:1</title>
<style>
  body { margin:0; font:15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; color:#1f2328; background:#fff; }
  main { max-width: 1150px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 26px; margin: 0 0 6px; } h2 { font-size: 19px; margin: 36px 0 10px; }
  .lead { color:#656d76; max-width: 780px; }
  .verdict { background:#f6f8fa; border-left: 4px solid #1a7f37; padding: 14px 18px; margin: 20px 0; max-width: 820px; font-size: 16px; }
  .how { max-width: 820px; } .how li { margin: 4px 0; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; width: 100%; }
  th, td { padding: 8px 10px; border-bottom: 1px solid #d8dee4; text-align: right; vertical-align: top; }
  th { background:#f6f8fa; font-weight: 600; } th small { font-weight: 400; color:#656d76; }
  th:first-child, td:first-child { text-align: left; } td:first-child { min-width: 300px; }
  .desc { font-size: 12.5px; color:#656d76; margin-top: 2px; }
  .pos { color:#1a7f37; } .neg { color:#cf222e; }
  tr.ok td { background:#f0f9f2; } tr.ref td { background:#fafafa; font-style: italic; }
  .tag { font-size: 12px; padding: 2px 8px; border-radius: 10px; background:#eaeef2; white-space: nowrap; font-style: normal; }
  .tag.yes { background:#1a7f37; color:#fff; } .tag.no { background:#eaeef2; color:#656d76; }
</style></head><body><main>
<h1>Estudio del oro: operaciones 3:1</h1>
<p class="lead">${goldStrategies.length} estrategias probadas en el oro. En cada operación se arriesgan 10 € (el 1 % de 1.000 €) para intentar ganar 30 €. Comisiones incluidas.</p>
<div class="verdict">${verdict}</div>

<ul class="how">
  <li><b>Etapa de entrenamiento y etapa de prueba:</b> una estrategia solo vale si gana en las dos. Si solo gana en una, era suerte.</li>
  <li><b>Aprobada</b> = ganó dinero en las dos etapas <b>y</b> ganó a comprar al azar en las dos.</li>
  <li><b>Peor racha</b> = lo máximo que llegó a ir perdiendo desde su mejor momento, antes de recuperarse.</li>
  <li>Con ratio 3:1 es normal acertar solo 3 de cada 10: cada acierto paga tres fallos.</li>
  <li>Ojo: el oro ha subido muchísimo desde 2019. Comprarlo y guardarlo ha ganado más que cualquier bot, pero con bajones mucho más grandes.</li>
</ul>

${sections.map(sectionHtml).join('')}
</main></body></html>`;

await fs.mkdir(path.join(ROOT, 'resultados'), { recursive: true });
const file = path.join(ROOT, 'resultados', 'oro.html');
await fs.writeFile(file, html);
console.log(`\nAprobadas: ${approved.length}. Informe: ${file}`);
