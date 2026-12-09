// Genera resultados/informe.html: un panel autocontenido (sin internet) con los resultados.

import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const pct = (x, d = 1) => (Number.isFinite(x) ? (x * 100).toLocaleString('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d }) + ' %' : '–');
const num = (x, d = 2) => (Number.isFinite(x) ? x.toLocaleString('es-ES', { maximumFractionDigits: d, minimumFractionDigits: d }) : '–');
const date = (t) => new Date(t).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const sign = (x) => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');
const rrLabel = (rr) => (rr === null ? '—' : `${String(rr).replace('.', ',')} : 1`);

function lineChart(series, { width = 560, height = 220 } = {}) {
  const pad = { l: 56, r: 12, t: 12, b: 26 };
  const pts = series.flatMap((s) => s.points);
  const t0 = Math.min(...pts.map((p) => p.t));
  const t1 = Math.max(...pts.map((p) => p.t));
  let v0 = Math.min(...pts.map((p) => p.v));
  let v1 = Math.max(...pts.map((p) => p.v));
  const m = (v1 - v0) * 0.06 || 1;
  v0 -= m;
  v1 += m;
  const x = (t) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (width - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - v0) / (v1 - v0)) * (height - pad.t - pad.b);
  const ticks = [v0 + m, (v0 + v1) / 2, v1 - m];
  const grid = ticks
    .map((v) => `<line x1="${pad.l}" x2="${width - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="axis">${num(v, 0)}</text>`)
    .join('');
  const lines = series
    .map((s) => `<polyline fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" points="${s.points.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}"/>`)
    .join('');
  return `<svg viewBox="0 0 ${width} ${height}" class="chart" role="img">${grid}
    <text x="${pad.l}" y="${height - 6}" class="axis">${date(t0)}</text>
    <text x="${width - pad.r}" y="${height - 6}" text-anchor="end" class="axis">${date(t1)}</text>${lines}</svg>`;
}

export async function writeReport(res) {
  const { runs, benchmarks, byRR, byTF, byType, config, candidateRules } = res;
  const bhOf = (r) => benchmarks.find((b) => b.symbol === r.symbol && b.tf === r.tf);
  const cands = runs.filter((r) => r.candidate).sort((a, b) => b.is.profitFactor - a.is.profitFactor);
  const oosPos = cands.filter((r) => r.oos.returnPct > 0);
  const beatBH = cands.filter((r) => r.oos.returnPct > bhOf(r).oos.returnPct);
  const calmer = cands.filter((r) => r.oos.returnPct > 0 && r.oos.maxDD < bhOf(r).oos.maxDD / 2);

  let verdict;
  if (!cands.length) {
    verdict = 'Ninguna combinación ha superado los criterios mínimos en el periodo de entrenamiento. Con estas estrategias y estos costes, no hay nada que merezca pasar a paper trading.';
  } else if (oosPos.length / cands.length < 0.6) {
    verdict = `Solo ${oosPos.length} de ${cands.length} candidatas siguieron ganando en la prueba a ciegas. Eso apunta a que gran parte de lo que parecía funcionar era suerte o sobreajuste. Ninguna debería pasar a dinero real todavía.`;
  } else {
    const labels = [...new Set(oosPos.map((r) => r.label))].join(', ');
    const cagrs = oosPos.map((r) => r.oos.cagr).sort((a, b) => a - b);
    const median = cagrs[Math.floor(cagrs.length / 2)];
    const beatInFalling = beatBH.filter((r) => bhOf(r).oos.returnPct < 0).length;
    verdict =
      `${oosPos.length} de ${cands.length} candidatas siguieron ganando en la prueba a ciegas (estrategias: ${labels}). ` +
      `Pero ganan poco: la mediana es un ${pct(median)} al año, con caídas muy pequeñas. ` +
      `De las ${beatBH.length} que ganan a comprar y mantener, ${beatInFalling} lo hacen solo porque el mercado cayó. ` +
      `Es una señal prometedora pero no definitiva: el siguiente paso es paper trading con las mejores.`;
  }

  const tile = (label, value, note = '') => `<div class="tile"><div class="tlabel">${label}</div><div class="tvalue">${value}</div><div class="tnote">${note}</div></div>`;

  const rrRows = byRR
    .map(
      (r) => `<tr><td>${rrLabel(r.rr)}</td><td>${r.trades.toLocaleString('es-ES')}</td><td>${pct(r.winRate)}</td><td>${pct(r.breakEvenWinRate)}</td>
      <td class="${sign(r.avgR)}">${num(r.avgR, 3)} R</td></tr>`
    )
    .join('');

  const tfRows = byTF
    .map(
      (r) => `<tr><td>${r.tf}</td><td>${r.trades.toLocaleString('es-ES')}</td><td>${pct(r.avgAbsGrossPct, 2)}</td><td>${pct(r.avgCostPct, 2)}</td>
      <td>${pct(r.costShare, 0)}</td><td class="${sign(r.avgR)}">${num(r.avgR, 3)} R</td></tr>`
    )
    .join('');

  const typeRows = byType
    .map((r) => {
      const c = cands.filter((x) => x.type === r.type);
      return `<tr><td>${esc(r.type)}</td><td>${r.trades.toLocaleString('es-ES')}</td><td>${pct(r.winRate)}</td><td class="${sign(r.avgR)}">${num(r.avgR, 3)} R</td>
      <td>${c.length}</td><td>${c.filter((x) => x.oos.returnPct > 0).length}</td></tr>`;
    })
    .join('');

  const runCells = (m) =>
    `<td class="${sign(m.returnPct)}">${pct(m.returnPct)}</td><td>${pct(m.maxDD)}</td><td>${num(m.profitFactor)}</td><td>${m.trades}</td>`;

  const candRows = cands
    .map((r) => {
      const bh = bhOf(r);
      return `<tr><td>${esc(r.name)}</td><td>${r.tf}</td><td>${esc(r.label)}</td><td>${rrLabel(r.rr)}</td>
      ${runCells(r.is)}${runCells(r.oos)}
      <td class="${sign(bh.oos.returnPct)}">${pct(bh.oos.returnPct)}</td><td>${pct(bh.oos.maxDD)}</td>
      <td>${r.oos.killTime ? 'Sí, ' + date(r.oos.killTime) : 'No'}</td></tr>`;
    })
    .join('');

  const charts = cands
    .slice(0, 6)
    .map((r) => {
      const bh = bhOf(r);
      return `<figure><figcaption><b>${esc(r.name)} · ${r.tf}</b> · ${esc(r.label)} · ${rrLabel(r.rr)}<br>
      <span class="sw" style="background:#2563eb"></span>Bot: ${pct(r.oos.returnPct)} (caída máx. ${pct(r.oos.maxDD)})
      &nbsp; <span class="sw" style="background:#9ca3af"></span>Comprar y mantener: ${pct(bh.oos.returnPct)} (caída máx. ${pct(bh.oos.maxDD)})</figcaption>
      ${lineChart([
        { points: bh.oos.curve, color: '#9ca3af' },
        { points: r.oosCurve, color: '#2563eb' },
      ])}</figure>`;
    })
    .join('');

  const videoRows = runs
    .filter((r) => r.strategy === 'video_original')
    .map((r) => {
      const bh = bhOf(r);
      return `<tr><td>${esc(r.name)}</td><td>${r.tf}</td>${runCells(r.is)}${runCells(r.oos)}<td class="${sign(bh.oos.returnPct)}">${pct(bh.oos.returnPct)}</td><td>${pct(bh.oos.maxDD)}</td></tr>`;
    })
    .join('');

  const allRows = runs
    .map(
      (r) => `<tr class="${r.candidate ? 'cand' : ''}"><td>${esc(r.name)}</td><td>${r.tf}</td><td>${esc(r.label)}</td><td>${rrLabel(r.rr)}</td>
      ${runCells(r.is)}<td>${pct(r.is.winRate)}</td>${runCells(r.oos)}<td>${pct(r.oos.winRate)}</td></tr>`
    )
    .join('');

  const periodText = [...new Set(benchmarks.map((b) => `${b.type}: entrenamiento ${date(b.isRange[0])}–${date(b.isRange[1])}, prueba a ciegas ${date(b.oosRange[0])}–${date(b.oosRange[1])}`))]
    .map((s) => `<li>${esc(s)}</li>`)
    .join('');

  const html = `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Laboratorio del bot · Resultados</title>
<style>
  :root { --fg:#1f2328; --muted:#656d76; --line:#d8dee4; --bg:#ffffff; --soft:#f6f8fa; --pos:#1a7f37; --neg:#cf222e; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
  main { max-width: 1100px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 26px; margin: 0 0 4px; } h2 { font-size: 19px; margin: 40px 0 8px; }
  .sub, .note, figcaption, .axis { color: var(--muted); } .note { font-size: 14px; max-width: 760px; }
  .verdict { background: var(--soft); border-left: 4px solid #2563eb; padding: 14px 18px; margin: 20px 0; max-width: 820px; }
  .tiles { display:grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; }
  .tile { border:1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
  .tlabel { font-size: 13px; color: var(--muted); } .tvalue { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; } .tnote { font-size: 12px; color: var(--muted); }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; font-size: 13.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 10px; border-bottom: 1px solid var(--line); text-align: right; white-space: nowrap; }
  th { font-weight: 600; background: var(--soft); } th:first-child, td:first-child { text-align: left; }
  td:nth-child(3) { text-align: left; } .group th { text-align: center; }
  .pos { color: var(--pos); } .neg { color: var(--neg); } tr.cand td { background: #f1f8ff; }
  .charts { display:grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 24px; }
  figure { margin: 0; } figcaption { font-size: 13px; margin-bottom: 4px; }
  .chart { width: 100%; height: auto; } .grid { stroke: var(--line); } .axis { font-size: 11px; fill: var(--muted); }
  .sw { display:inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
  details summary { cursor: pointer; font-weight: 600; margin: 8px 0; }
  ul { padding-left: 20px; } li { margin: 3px 0; }
</style></head>
<body><main>
<h1>Laboratorio del bot: resultados del backtest</h1>
<div class="sub">Generado el ${new Date(res.generatedAt).toLocaleString('es-ES')} · ${runs.length} combinaciones de mercado, temporalidad, estrategia y ratio</div>

<div class="verdict"><b>Veredicto.</b> ${esc(verdict)}</div>

<div class="tiles">
  ${tile('Combinaciones probadas', runs.length)}
  ${tile('Candidatas en entrenamiento', cands.length, `≥ ${candidateRules.minTrades} operaciones, factor de beneficio ≥ ${num(candidateRules.minProfitFactor)}, caída ≤ ${pct(candidateRules.maxDD, 0)}`)}
  ${tile('Siguen ganando a ciegas', `${oosPos.length} / ${cands.length}`, 'rentabilidad positiva en datos que no se usaron para elegirlas')}
  ${tile('Ganan a comprar y mantener', `${beatBH.length} / ${cands.length}`, `en rentabilidad, a ciegas; ${beatBH.filter((r) => bhOf(r).oos.returnPct < 0).length} de ellas porque el mercado cayó`)}
  ${tile('Más tranquilas que comprar y mantener', `${calmer.length} / ${cands.length}`, 'positivas y con menos de la mitad de caída máxima')}
</div>

<h2>¿Qué ratio beneficio/riesgo funciona mejor?</h2>
<p class="note">"R" es lo que se arriesga en cada operación. +0,10 R de media significa ganar, de media, un 10 % de lo arriesgado por operación, ya descontados los costes. Para ganar dinero, el % de aciertos tiene que ser mayor que el % de aciertos necesario.</p>
<div class="scroll"><table><tr><th>Ratio</th><th>Operaciones</th><th>% aciertos</th><th>% aciertos necesario</th><th>Resultado medio</th></tr>${rrRows}</table></div>

<h2>¿Cuánto se comen los costes según la temporalidad?</h2>
<p class="note">Cuanto más corta es la operación, menos se mueve el precio y más pesan las comisiones y el deslizamiento. Esto responde a la idea de "ganar muy poco en cada operación".</p>
<div class="scroll"><table><tr><th>Temporalidad</th><th>Operaciones</th><th>Movimiento medio</th><th>Costes medios</th><th>Costes / movimiento</th><th>Resultado medio</th></tr>${tfRows}</table></div>

<h2>Por tipo de mercado</h2>
<div class="scroll"><table><tr><th>Mercado</th><th>Operaciones</th><th>% aciertos</th><th>Resultado medio</th><th>Candidatas</th><th>Positivas a ciegas</th></tr>${typeRows}</table></div>

<h2>Candidatas: entrenamiento frente a prueba a ciegas</h2>
<p class="note">Se eligieron solo con el periodo de entrenamiento. Lo que importa es la parte "a ciegas": si ahí se hunden, era suerte. La última columna indica si el interruptor de emergencia (caída del ${pct(config.killSwitchDrawdownPct, 0)}) habría apagado el bot.</p>
${
  cands.length
    ? `<div class="scroll"><table>
<tr class="group"><th colspan="4"></th><th colspan="4">Entrenamiento</th><th colspan="4">Prueba a ciegas</th><th colspan="2">Comprar y mantener (a ciegas)</th><th></th></tr>
<tr><th>Mercado</th><th>Temp.</th><th>Estrategia</th><th>Ratio</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>Rent.</th><th>Caída máx.</th><th>¿Se apaga?</th></tr>
${candRows}</table></div>`
    : '<p>No hay candidatas.</p>'
}

${charts ? `<h2>Prueba a ciegas: las 6 mejores candidatas frente a comprar y mantener</h2><p class="note">Capital inicial: ${config.initialCapital} en cada gráfico.</p><div class="charts">${charts}</div>` : ''}

<h2>La estrategia del vídeo 1, tal cual</h2>
<p class="note">Cruce de medias 20/50 con todo el capital, sin stop y sin gestión del riesgo, como en el tutorial.</p>
<div class="scroll"><table>
<tr class="group"><th colspan="2"></th><th colspan="4">Entrenamiento</th><th colspan="4">Prueba a ciegas</th><th colspan="2">Comprar y mantener (a ciegas)</th></tr>
<tr><th>Mercado</th><th>Temp.</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>Rent.</th><th>Caída máx.</th></tr>
${videoRows}</table></div>

<details><summary>Todas las combinaciones (${runs.length})</summary>
<div class="scroll"><table>
<tr class="group"><th colspan="4"></th><th colspan="5">Entrenamiento</th><th colspan="5">Prueba a ciegas</th></tr>
<tr><th>Mercado</th><th>Temp.</th><th>Estrategia</th><th>Ratio</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>% aciertos</th><th>Rent.</th><th>Caída máx.</th><th>F. benef.</th><th>Ops</th><th>% aciertos</th></tr>
${allRows}</table></div></details>

<h2>Supuestos</h2>
<ul class="note">
  <li>Capital inicial ${config.initialCapital}. Comisión ${pct(config.feePct, 2)} por compra y por venta; deslizamiento ${pct(config.slippagePct, 2)} en órdenes a mercado.</li>
  <li>Riesgo máximo por operación ${pct(config.riskPerTradePct, 1)} del capital; sin apalancamiento; solo compras (sin cortos).</li>
  <li>Límite de pérdida diaria ${pct(config.dailyLossLimitPct, 0)}: ese día no se abren más operaciones.</li>
  <li>La señal se calcula al cierre de la vela y se compra en la apertura de la siguiente. Si en una vela se tocan el stop y el objetivo, se cuenta como stop.</li>
  ${periodText}
  <li>No incluye impuestos ni el coste de cambiar euros a dólares. Los precios de acciones son de Yahoo Finance, ajustados por splits pero sin dividendos.</li>
  <li>Elegir hoy Nvidia o Google introduce un sesgo: sabemos que subieron mucho. Por eso se comparan siempre con comprar y mantener.</li>
</ul>
</main></body></html>`;

  const file = path.join(ROOT, 'resultados', 'informe.html');
  await fs.writeFile(file, html);
  return file;
}
