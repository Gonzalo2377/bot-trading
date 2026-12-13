// BOT DE ORO: todas las ideas con alguna base (estudios o fama), decididas ANTES de mirar resultados.
// Datos: src/oro_datos.js (node src/oro_datos.js antes).
//
// Cómo se juzga (decidido antes):
//  - Se elige SOLO con los años de "estudio"; los de "examen" no se miran para elegir.
//      Diario (fondo GLD, 2005–hoy): estudio 2005–2012 y 2013–2018 · examen 2019–2022 y 2023–hoy
//      Por horas (PAXG en Binance, 2020–hoy): estudio sep 2020–2022 y 2023–24 · examen 2025–hoy
//  - Pasa al examen si en los dos tramos de estudio gana dinero, cae menos que guardar el oro
//    y gana más por cada euro de caída que guardar el oro.
//  - Todo es "todo dentro o fuera" (1.000 € en oro o en liquidez), y se entra/sale en la apertura de la vela siguiente.
//  - Costes por lado: GLD 0,08 %; PAXG en Binance 0,14 % (como el bot); "barato" 0,03 % (futuros o CFD con poco margen).
//   node src/oro_bot.js
import { loadCandles, resample } from './candles.js';
import { sma, ema, rsi, atr, highestPrev, lowestPrev } from './indicators.js';

const DAY = 864e5, H = 36e5;
const D = (s) => Date.parse(s + 'T00:00:00Z');

// ---------- Motor 1: exposición (0 = fuera, 1 = dentro, −1 = en corto), decidida al cierre y aplicada en la apertura siguiente ----------
function exposicion(c, pos, coste, from, to) {
  let eq = 1000, p = 0, pk = 1000, dd = 0, ops = 0, dentro = 0, n = 0; const curva = [];
  for (let j = 1; j < c.length; j++) {
    if (c[j].t < from || c[j].t >= to) { if (c[j].t < from) p = 0; continue; }
    const np = pos(j - 1) ?? 0;
    eq *= 1 + p * (c[j].o / c[j - 1].c - 1);                // hueco entre cierre y apertura, con la posición anterior
    if (np !== p) { eq *= 1 - Math.abs(np - p) * coste; if (np) ops++; p = np; }
    eq *= 1 + p * (c[j].c / c[j].o - 1);
    if (p < 0) eq *= 1 - 0.0001 * (c[j].t - c[j - 1].t) / DAY * 0.3; // ~1 % al año por mantener un corto
    pk = Math.max(pk, eq); dd = Math.max(dd, 1 - eq / pk); n++; if (p) dentro++; curva.push(eq);
  }
  return { eq, dd, ops, dentro: dentro / Math.max(1, n), curva };
}
// ---------- Motor 2: operaciones con stop / objetivo / stop que sigue / tiempo (todo el dinero en cada una) ----------
function operaciones(c, senal, coste, from, to) {
  let eq = 1000, pk = 1000, dd = 0, ops = 0, t = null, dentro = 0, n = 0; const curva = [];
  for (let j = 1; j < c.length; j++) {
    if (c[j].t < from || c[j].t >= to) continue;
    n++;
    if (!t) {
      const s = senal(j - 1);
      if (s) { const e = c[j].o; t = { e, d: s.lado || 1, stop: e - (s.lado || 1) * s.stopDist, tp: s.tpDist ? e + (s.lado || 1) * s.tpDist : null, trail: s.trail, best: e, k: 0, max: s.max, salir: s.salir }; eq *= 1 - coste; ops++; }
    }
    if (t) {
      dentro++;
      const x = c[j], d = t.d, prev = t.mark ?? t.e;
      let out = null;
      if (d > 0 ? x.l <= t.stop : x.h >= t.stop) out = d > 0 ? Math.min(t.stop, x.o) : Math.max(t.stop, x.o);
      else if (t.tp != null && (d > 0 ? x.h >= t.tp : x.l <= t.tp)) out = d > 0 ? Math.max(t.tp, x.o) : Math.min(t.tp, x.o);
      else if ((t.max && ++t.k >= t.max) || t.salir?.(j)) out = x.c;
      const px = out ?? x.c;
      eq *= 1 + d * (px / prev - 1); t.mark = px;
      if (out != null) { eq *= 1 - coste; t = null; }
      else if (t.trail) { t.best = d > 0 ? Math.max(t.best, x.h) : Math.min(t.best, x.l); t.stop = d > 0 ? Math.max(t.stop, t.best - t.trail(j)) : Math.min(t.stop, t.best + t.trail(j)); }
    }
    pk = Math.max(pk, eq); dd = Math.max(dd, 1 - eq / pk); curva.push(eq);
  }
  return { eq, dd, ops, dentro: dentro / Math.max(1, n), curva };
}

// ---------- Datos ----------
const gld = await loadCandles('GLD', '1d');
const tip = new Map((await loadCandles('TIP', '1d')).map((x) => [x.t, x.c]));
const uup = new Map((await loadCandles('UUP', '1d')).map((x) => [x.t, x.c]));
const px1 = (await loadCandles('PAXGUSDT', 'oro1h')).filter((x) => x.t >= D('2020-09-01'));
const px4 = resample(px1, '1h', '4h'), pxd = resample(px1, '1h', '1d');

// Indicadores para una serie
function ind(c) {
  const cl = c.map((x) => x.c);
  return { cl, s5: sma(cl, 5), s20: sma(cl, 20), s50: sma(cl, 50), s100: sma(cl, 100), s200: sma(cl, 200), e200: ema(cl, 200), r2: rsi(cl, 2), r14: rsi(cl, 14), a: atr(c, 14), a20: atr(c, 20),
    hh20: highestPrev(c.map((x) => x.h), 20), ll10: lowestPrev(c.map((x) => x.l), 10), hh55: highestPrev(c.map((x) => x.h), 55), ll20: lowestPrev(c.map((x) => x.l), 20),
    hh48: highestPrev(c.map((x) => x.h), 48), hh96: highestPrev(c.map((x) => x.h), 96),
    vol: cl.map((_, i) => { if (i < 20) return NaN; let s = 0, m = 0; const r = []; for (let k = i - 19; k <= i; k++) r.push(Math.log(cl[k] / cl[k - 1])); m = r.reduce((a, b) => a + b, 0) / 20; for (const x of r) s += (x - m) ** 2; return Math.sqrt(s / 19); }),
    sd20: cl.map((_, i) => { if (i < 19) return NaN; const w = cl.slice(i - 19, i + 1), m = w.reduce((a, b) => a + b, 0) / 20; return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / 20); }) };
}
const m4 = new Map(px4.map((x, i) => [x.t, i]));
const G = ind(gld), P1 = ind(px1), P4 = ind(px4), PD = ind(pxd);
const ret = (cl, i, n) => (i >= n ? cl[i] / cl[i - n] - 1 : NaN);
const lastBefore = (m, t, n) => { let v = null, k = 0; for (let d = 0; d < 10 && v == null; d++) v = m.get(t - d * DAY); return v; };
const hace = (m, t, dias) => lastBefore(m, t - dias * DAY);
// Estado para estrategias "con memoria" (entrar con una regla y salir con otra)
const conMemoria = (entra, sale) => { let dentro = 0, last = -1; return (i) => { if (i <= last) { dentro = 0; } last = i; if (!dentro && entra(i)) dentro = 1; else if (dentro && sale(i)) dentro = 0; return dentro; }; };
const volObj = (X, i, objetivo, porDia) => Math.min(1, objetivo / (X.vol[i] * Math.sqrt(porDia)));

// ---------- Ideas diarias (GLD) ----------
const IDEAS_D = [
  ['Guardar el oro y no tocar', () => () => 1],
  ['Tendencia: precio sobre su media de 50 días', () => (i) => +(G.cl[i] > G.s50[i])],
  ['Tendencia: precio sobre su media de 100 días', () => (i) => +(G.cl[i] > G.s100[i])],
  ['Tendencia: precio sobre su media de 200 días', () => (i) => +(G.cl[i] > G.s200[i])],
  ['Tendencia: media de 50 sobre la de 200', () => (i) => +(G.s50[i] > G.s200[i])],
  ['Momento: sube en 3 meses', () => (i) => +(ret(G.cl, i, 63) > 0)],
  ['Momento: sube en 6 meses', () => (i) => +(ret(G.cl, i, 126) > 0)],
  ['Momento: sube en 12 meses', () => (i) => +(ret(G.cl, i, 252) > 0)],
  ['Momento 12 meses, también en corto', () => (i) => (ret(G.cl, i, 252) > 0 ? 1 : ret(G.cl, i, 252) < 0 ? -1 : 0)],
  ['Tortuga: entra en máx. de 55 días, sale en mín. de 20', () => conMemoria((i) => G.cl[i] > G.hh55[i], (i) => G.cl[i] < G.ll20[i])],
  ['Tortuga corta: máx. de 20, sale en mín. de 10', () => conMemoria((i) => G.cl[i] > G.hh20[i], (i) => G.cl[i] < G.ll10[i])],
  ['Rebote: RSI 2 días < 10 en tendencia, sale sobre media 5', () => { let k = 0; return conMemoria((i) => G.r2[i] < 10 && G.cl[i] > G.s200[i] && ((k = 0), true), (i) => G.cl[i] > G.s5[i] || ++k >= 10); }],
  ['Calendario: solo de diciembre a febrero', () => (i) => +[11, 0, 1].includes(new Date(gld[i + 1]?.t ?? gld[i].t + DAY).getUTCMonth())],
  ['Calendario: todo menos mayo y junio', () => (i) => +![4, 5].includes(new Date(gld[i + 1]?.t ?? gld[i].t + DAY).getUTCMonth())],
  ['Calendario: otoño (septiembre a noviembre)', () => (i) => +[8, 9, 10].includes(new Date(gld[i + 1]?.t ?? gld[i].t + DAY).getUTCMonth())],
  ['Macro: bonos de inflación suben en 3 meses (tipos reales bajan)', () => (i) => { const a = tip.get(gld[i].t), b = hace(tip, gld[i].t, 91); return a && b ? +(a > b) : 0; }],
  ['Macro: dólar baja en 3 meses', () => (i) => { const a = uup.get(gld[i].t), b = hace(uup, gld[i].t, 91); return a && b ? +(a < b) : 0; }],
  ['Media de 200 + tipos reales bajando', () => (i) => { const a = tip.get(gld[i].t), b = hace(tip, gld[i].t, 91); return +(G.cl[i] > G.s200[i] && !!a && !!b && a > b); }],
  ['Media de 200 o tipos reales bajando', () => (i) => { const a = tip.get(gld[i].t), b = hace(tip, gld[i].t, 91); return +(G.cl[i] > G.s200[i] || (!!a && !!b && a > b)); }],
  ['Guardar con riesgo constante (12 % al año)', () => (i) => volObj(G, i, 0.12, 252) || 0],
  ['Media de 200 con riesgo constante', () => (i) => (G.cl[i] > G.s200[i] ? volObj(G, i, 0.12, 252) || 0 : 0)],
  ['Momento 12 meses con riesgo constante', () => (i) => (ret(G.cl, i, 252) > 0 ? volObj(G, i, 0.12, 252) || 0 : 0)],
];
const OPS_D = [
  ['Como el bot de criptos: ruptura 20 días + media 200, 3:1', (i) => G.cl[i] > G.hh20[i] && G.cl[i - 1] <= G.hh20[i - 1] && G.cl[i] > G.e200[i] && { stopDist: 2 * G.a[i], tpDist: 6 * G.a[i] }],
  ['Ruptura 55 días, stop que sigue a 3 ATR', (i) => G.cl[i] > G.hh55[i] && G.cl[i] > G.e200[i] && { stopDist: 2 * G.a[i], trail: (j) => 3 * G.a[j] }],
];
// ---------- Ideas por horas (PAXG) ----------
const h = (c, i) => new Date(c[i + 1]?.t ?? c[i].t + H).getUTCHours(); // hora de la vela que viene
const finde = (c, i) => { const d = new Date(c[i + 1]?.t ?? c[i].t + H); const w = d.getUTCDay(); return w === 6 || w === 0 || (w === 5 && d.getUTCHours() >= 21); };
const IDEAS_H = [
  ['Guardar PAXG y no tocar', () => () => 1],
  ['Solo de noche: de 21:00 a 13:00 UTC', () => (i) => +(h(px1, i) >= 21 || h(px1, i) < 13)],
  ['Solo horario de Asia: de 0:00 a 8:00 UTC', () => (i) => +(h(px1, i) < 8)],
  ['Sin fines de semana', () => (i) => +!finde(px1, i)],
  ['Tendencia 4 h: precio sobre su media de 200 (en velas de 1 h)', () => (i) => { const k = m4.get(Math.floor((px1[i].t + H) / (4 * H)) * 4 * H - 4 * H); return k >= 200 ? +(P4.cl[k] > P4.e200[k]) : 0; }],
];
const OPS_H = [
  ['Como el bot: ruptura 96 velas 4 h + media 200, 3:1', px4, P4, (X, i) => X.cl[i] > X.hh96[i] && X.cl[i - 1] <= X.hh96[i - 1] && X.cl[i] > X.e200[i] && { stopDist: 2 * X.a[i], tpDist: 6 * X.a[i] }],
  ['Ruptura 48 velas 4 h + media 200, 3:1', px4, P4, (X, i) => X.cl[i] > X.hh48[i] && X.cl[i - 1] <= X.hh48[i - 1] && X.cl[i] > X.e200[i] && { stopDist: 2 * X.a[i], tpDist: 6 * X.a[i] }],
  ['Ruptura 96 velas 4 h, stop que sigue a 3 ATR', px4, P4, (X, i) => X.cl[i] > X.hh96[i] && X.cl[i - 1] <= X.hh96[i - 1] && X.cl[i] > X.e200[i] && { stopDist: 2 * X.a[i], trail: (j) => 3 * X.a[j] }],
  ['Rebote 4 h: RSI < 30 bajo la banda de Bollinger', px4, P4, (X, i) => X.r14[i] < 30 && X.cl[i] < X.s20[i] - 2 * X.sd20[i] && { stopDist: 2 * X.a[i], tpDist: Math.max(X.s20[i] - X.cl[i], X.a[i]), max: 10 }],
  ['Rebote diario: RSI 2 < 10 en tendencia', pxd, PD, (X, i) => X.r2[i] < 10 && X.cl[i] > X.s200[i] && { stopDist: 3 * X.a[i], tpDist: Math.max(X.s5[i] - X.cl[i], 0.5 * X.a[i]), max: 10 }],
  ['Ruptura del rango de Asia en Londres (cierra a las 20 UTC)', px1, P1, (X, i, c = px1) => {
    const t = c[i].t, hr = new Date(t).getUTCHours(); if (hr < 7 || hr > 11) return null;
    const d0 = Math.floor(t / DAY) * DAY; let hi = -Infinity, lo = Infinity;
    for (let k = i; k >= 0 && c[k].t >= d0; k--) if (new Date(c[k].t).getUTCHours() < 7) { hi = Math.max(hi, c[k].h); lo = Math.min(lo, c[k].l); }
    if (!(hi > lo) || !(X.cl[i] > hi && X.cl[i - 1] <= hi)) return null;
    return { stopDist: X.cl[i] - lo, salir: (j) => new Date(c[j].t).getUTCHours() >= 20 };
  }],
];

const pct = (r) => `${String(Math.round(r.eq)).padStart(5)} € (${String(Math.round(r.dd * 100)).padStart(2)} %)`;
const ratio = (r) => (r.eq / 1000 - 1) / Math.max(r.dd, 0.02);
function tabla(titulo, periodos, filas, nEstudio) {
  console.log(`\n${titulo}\n  1.000 € acaban en... (peor caída) · ${periodos.map(([p]) => p).join(' | ')}   [E = estudio, X = examen]`);
  const res = filas.map(([n, run]) => [n, periodos.map(([, f, t]) => run(f, t))]);
  const ref = res[0][1];
  for (const [n, rs] of res) {
    const pasa = rs.slice(0, nEstudio).every((r, k) => r.eq > 1000 && r.dd <= ref[k].dd && ratio(r) > ratio(ref[k]));
    console.log(`  ${pasa ? '✔' : ' '} ${n.padEnd(62)} ${rs.map((r, k) => (k < nEstudio ? 'E ' : 'X ') + pct(r)).join(' | ')} · ${rs.reduce((a, r) => a + r.ops, 0)} op · dentro ${Math.round(rs.at(-1).dentro * 100)} %`);
  }
}
const PD_ = [['2005–12', D('2005-01-01'), D('2013-01-01')], ['2013–18', D('2013-01-01'), D('2019-01-01')], ['2019–22', D('2019-01-01'), D('2023-01-01')], ['2023–hoy', D('2023-01-01'), Date.now()]];
tabla('ORO DIARIO (fondo GLD, coste 0,08 % por lado)', PD_, [...IDEAS_D.map(([n, mk]) => [n, (f, t) => exposicion(gld, mk(), 0.0008, f, t)]), ...OPS_D.map(([n, s]) => [n, (f, t) => operaciones(gld, s, 0.0008, f, t)])], 2);
const PH = [['sep 2020–22', D('2020-09-01'), D('2023-01-01')], ['2023–24', D('2023-01-01'), D('2025-01-01')], ['2025–hoy', D('2025-01-01'), Date.now()]];
for (const [nc, coste] of [['PAXG en Binance, 0,14 % por lado', 0.0014], ['barato, 0,03 % por lado', 0.0003]]) {
  tabla(`ORO POR HORAS (PAXG, ${nc})`, PH, [
    ...IDEAS_H.map(([n, mk]) => [n, (f, t) => exposicion(px1, mk(), coste, f, t)]),
    ...OPS_H.map(([n, c, X, s]) => [n, (f, t) => operaciones(c, (i) => i > 0 && s(X, i), coste, f, t)]),
  ], 2);
}

// ---------- Más a fondo con las que mejor salen ----------
const anual = (r, f, t) => (Math.pow(r.eq / 1000, 365 * DAY / (Math.min(t, Date.now()) - f)) - 1);
const res = (r, f, t) => `${Math.round(r.eq).toLocaleString('es-ES').padStart(6)} € (caída ${String(Math.round(r.dd * 100)).padStart(2)} %, ${(anual(r, f, t) * 100).toFixed(1).padStart(5)} %/año)`;
// 1) Toda la historia de GLD de una vez, y sin el gran subidón de 2005–2012
const elegir = (n) => [...IDEAS_D.map(([a, mk]) => [a, () => mk()]), ...OPS_D.map(([a, s]) => [a, s, true])].find(([a]) => a.startsWith(n));
const run = (n, c, f, t, coste = 0.0008) => { const [, x, op] = elegir(n); return op ? operaciones(c, x, coste, f, t) : exposicion(c, x(), coste, f, t); };
const FIN = ['Guardar el oro', 'Tendencia: precio sobre su media de 200', 'Momento: sube en 6', 'Calendario: solo de diciembre', 'Como el bot de criptos', 'Ruptura 55', 'Rebote: RSI', 'Tortuga: entra', 'Media de 200 con riesgo'];
console.log('\nTODA LA HISTORIA (GLD): 2005–hoy | 2013–hoy (sin el subidón de 2005–2012)');
for (const n of FIN) console.log('  ' + n.padEnd(42) + [D('2005-01-01'), D('2013-01-01')].map((f) => res(run(n, gld, f, Date.now()), f, Date.now())).join(' | '));

// 2) Calendario: ¿es diciembre–febrero especial, o cualquier tramo de 3 meses vale? (si es uno de 12 al azar, sospechoso)
const mes = (c, i) => new Date(c[i + 1]?.t ?? c[i].t + DAY).getUTCMonth();
console.log('\nCALENDARIO: cada tramo de 3 meses seguidos, GLD 2005–2012 | 2013–2018 | 2019–hoy');
const NOMBRES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
for (let m0 = 0; m0 < 12; m0++) {
  const ms = [m0, (m0 + 1) % 12, (m0 + 2) % 12];
  const r = [[D('2005-01-01'), D('2013-01-01')], [D('2013-01-01'), D('2019-01-01')], [D('2019-01-01'), Date.now()]].map(([f, t]) => exposicion(gld, (i) => +ms.includes(mes(gld, i)), 0.0008, f, t));
  console.log(`  ${ms.map((m) => NOMBRES[m]).join('-').padEnd(12)} ${r.map((x) => Math.round(x.eq).toString().padStart(5) + ' €').join(' | ')}`);
}
for (const [n, ms] of [['solo enero', [0]], ['dic-ene', [11, 0]], ['nov-feb', [10, 11, 0, 1]], ['dic-mar', [11, 0, 1, 2]]]) {
  const r = [[D('2005-01-01'), D('2013-01-01')], [D('2013-01-01'), D('2019-01-01')], [D('2019-01-01'), Date.now()]].map(([f, t]) => exposicion(gld, (i) => +ms.includes(mes(gld, i)), 0.0008, f, t));
  console.log(`  ${n.padEnd(12)} ${r.map((x) => Math.round(x.eq).toString().padStart(5) + ' €').join(' | ')}`);
}

// 3) Años nunca usados: futuro del oro 2000–2004 (antes de que existiera GLD)
const gcf = await loadCandles('GCF', '1d'), GC = ind(gcf);
console.log('\nAÑOS NUNCA USADOS: futuro del oro (GC=F) de sep 2000 a 2004');
const PAR = (Gx, cx) => ({ cal: (i) => +[11, 0, 1].includes(mes(cx, i)), m200: (i) => +(Gx.cl[i] > Gx.s200[i]), rup: (i) => i > 0 && Gx.cl[i] > Gx.hh20[i] && Gx.cl[i - 1] <= Gx.hh20[i - 1] && Gx.cl[i] > Gx.e200[i] && { stopDist: 2 * Gx.a[i], tpDist: 6 * Gx.a[i] }, rup55: (i) => Gx.cl[i] > Gx.hh55[i] && Gx.cl[i] > Gx.e200[i] && { stopDist: 2 * Gx.a[i], trail: (j) => 3 * Gx.a[j] } });
{ const X = PAR(GC, gcf), f = D('2001-06-01'), t = D('2005-01-01');
  console.log('  ' + [['Guardar', exposicion(gcf, () => 1, 0.0008, f, t)], ['Dic–feb', exposicion(gcf, X.cal, 0.0008, f, t)], ['Media 200', exposicion(gcf, X.m200, 0.0008, f, t)], ['Ruptura 20 (3:1)', operaciones(gcf, X.rup, 0.0008, f, t)], ['Ruptura 55 (sigue)', operaciones(gcf, X.rup55, 0.0008, f, t)]].map(([n, r]) => n + ': ' + Math.round(r.eq) + ' € (' + Math.round(r.dd * 100) + ' %)').join(' · ')); }

// 4) Vecinos de la ruptura: ¿es un ajuste suelto o una meseta?
console.log('\nVECINOS DE LA RUPTURA (GLD) 2005–12 | 2013–18 | 2019–22 | 2023–hoy');
for (const n of [10, 15, 20, 30, 40, 55]) for (const rr of [2, 3, 4]) {
  const hh = highestPrev(gld.map((x) => x.h), n);
  const s = (i) => i > 0 && G.cl[i] > hh[i] && G.cl[i - 1] <= hh[i - 1] && G.cl[i] > G.e200[i] && { stopDist: 2 * G.a[i], tpDist: rr * 2 * G.a[i] };
  console.log(`  ${String(n).padStart(2)} días ${rr}:1  ${PD_.map(([, f, t]) => pct(operaciones(gld, s, 0.0008, f, t))).join(' | ')}`);
}

// 5) En el oro que operaría el bot: PAXG en Binance (diario hecho con velas de 1 h, 0,14 % por lado), sep 2020–hoy
console.log('\nEN PAXG (Binance, 0,14 % por lado): sep 2020–22 | 2023–24 | 2025–hoy');
{ const X = PAR(PD, pxd);
  for (const [n, fn] of [['Guardar PAXG', (f, t) => exposicion(pxd, () => 1, 0.0014, f, t)], ['Dic–feb', (f, t) => exposicion(pxd, X.cal, 0.0014, f, t)], ['Media 200', (f, t) => exposicion(pxd, X.m200, 0.0014, f, t)], ['Ruptura 20 días (3:1)', (f, t) => operaciones(pxd, X.rup, 0.0014, f, t)], ['Ruptura 55 (sigue)', (f, t) => operaciones(pxd, X.rup55, 0.0014, f, t)]])
    console.log('  ' + n.padEnd(24) + PH.map(([, f, t]) => pct(fn(f, t))).join(' | ')); }

// 6) La noche: comprar al cierre de Nueva York y vender en la apertura, según lo que cueste cada operación
console.log('\nSOLO DE NOCHE (GLD: compra al cierre, vende en la apertura) 2005–12 | 2013–18 | 2019–22 | 2023–hoy');
for (const coste of [0, 0.0001, 0.0003, 0.0008]) {
  const r = PD_.map(([, f, t]) => { let eq = 1000, pk = 1000, dd = 0; for (let j = 1; j < gld.length; j++) { if (gld[j].t < f || gld[j].t >= t) continue; eq *= (1 - coste) ** 2 * (gld[j].o / gld[j - 1].c); pk = Math.max(pk, eq); dd = Math.max(dd, 1 - eq / pk); } return { eq, dd }; });
  console.log(`  coste ${(coste * 100).toFixed(2)} % por lado: ${r.map(pct).join(' | ')}`);
}

// 7) Invierno a invierno: ¿cuántos salen bien? (de diciembre a febrero, futuro del oro desde 2000 y GLD desde 2005)
{
  const serie = [...gcf.filter((x) => x.t < gld[0].t), ...gld.map((x) => ({ ...x, gld: true }))];
  const out = [];
  for (let y = 2001; y <= new Date().getUTCFullYear(); y++) {
    const a = serie.filter((x) => x.t >= D(`${y - 1}-12-01`) && x.t < D(`${y}-03-01`));
    if (a.length < 40 || a[0].gld !== a.at(-1).gld) continue;
    out.push([y, a.at(-1).c / a[0].o - 1]);
  }
  const ok = out.filter(([, r]) => r > 0).length;
  console.log(`\nINVIERNO A INVIERNO: suben ${ok} de ${out.length} · ` + out.map(([y, r]) => `${y - 1}/${String(y).slice(2)} ${r >= 0 ? '+' : ''}${(r * 100).toFixed(0)}%`).join(' '));
}
// 8) Mezclas (probadas DESPUÉS de ver lo anterior: tómalas con pinzas)
console.log('\nMEZCLAS (GLD) 2001–04* | 2005–12 | 2013–18 | 2019–22 | 2023–hoy   (*futuro del oro)');
{
  const mez = (c, Gx) => {
    const X = PAR(Gx, c);
    const invRup = () => { let t = null; return (i) => { if (X.cal(i)) return 1; return +(Gx.cl[i] > Gx.s200[i] && ret(Gx.cl, i, 126) > 0); }; };
    return [
      ['Invierno, y el resto del año solo si va en tendencia', (f, t) => exposicion(c, invRup(), 0.0008, f, t)],
      ['Mitad invierno + mitad ruptura 55 (sigue)', (f, t) => { const a = exposicion(c, X.cal, 0.0008, f, t), b = operaciones(c, X.rup55, 0.0008, f, t); const cv = a.curva.map((v, k) => (v + b.curva[k]) / 2); let pk = 0, dd = 0; for (const v of cv) { pk = Math.max(pk, v); dd = Math.max(dd, 1 - v / pk); } return { eq: cv.at(-1), dd }; }],
    ];
  };
  const per = [[D('2001-06-01'), D('2005-01-01'), gcf, GC], ...PD_.map(([, f, t]) => [f, t, gld, G])];
  for (let k = 0; k < 2; k++) console.log('  ' + mez(gld, G)[k][0].padEnd(52) + per.map(([f, t, c, Gx]) => pct(mez(c, Gx)[k][1](f, t))).join(' | '));
}
