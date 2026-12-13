// BOT DE ORO QUE OPERA CADA DÍA: reglas concretas en velas de 1 h (rupturas, tendencia, volumen, VWAP, velas, horarios).
// Todo decidido ANTES de mirar resultados:
//  - 9 familias con pocos ajustes cada una. Tendencia del día = cierre diario de ayer sobre/bajo su media de 50 días
//    (a favor: solo compras si sube, solo cortos si baja).
//  - Elegir: con sep 2020–2022 (estudio) y 2023–24 (prueba). 2025–hoy es el EXAMEN y no se usa para elegir.
//    Pasa si gana en estudio y en prueba y opera al menos 150 veces al año.
//  - Se compara con entrar AL AZAR con la misma salida (20 tiradas): si no le gana al azar, no hay nada.
//  - Costes por lado: 0 %, 0,02 % (futuros grandes), 0,035 % (Interactive Brokers, futuro de 1 onza), 0,14 % (PAXG en Binance) y 0,2 % (Interactive Brokers al contado con 1.000 €, por el mínimo de 2 $).
//  - Examen extra: futuro del oro de Nueva York (otro mercado, otros datos), jul 2024–hoy.
//   node src/oro_datos.js   (antes)
//   node src/oro_diario.js
import { loadCandles } from './candles.js';
import { sma, ema, rsi, atr, highestPrev, lowestPrev } from './indicators.js';
import { operaciones } from './oro_motor.js';

const DAY = 864e5, H = 36e5;
const D = (s) => Date.parse(s + 'T00:00:00Z');
const PER = [['estudio sep 2020–22', D('2020-09-01'), D('2023-01-01')], ['prueba 2023–24', D('2023-01-01'), D('2025-01-01')], ['EXAMEN 2025–hoy', D('2025-01-01'), Date.now()]];
const COSTES = [['0 % (sin comisiones: ¿hay algo de base?)', 0], ['0,02 % (futuros de oro grandes)', 0.0002], ['0,035 % (Interactive Brokers, futuro de 1 onza: ~1,2 $ por lado sobre ~4.150 $ + 1 tick)', 0.00035], ['0,14 % (PAXG en Binance, como el bot)', 0.0014], ['0,2 % (Interactive Brokers, oro al contado con 1.000 €: mínimo de 2 $ por orden)', 0.002]];

function preparar(c) {
  const cl = c.map((x) => x.c), hi = c.map((x) => x.h), lo = c.map((x) => x.l), v = c.map((x) => x.v);
  const d = []; for (const x of c) { const t = Math.floor(x.t / DAY) * DAY; if (d.at(-1)?.t === t) d.at(-1).c = x.c; else d.push({ t, c: x.c }); } // días aunque falten horas (el futuro cierra 1 h al día)
  const dc = d.map((x) => x.c), de = ema(dc, 50), dm = new Map(d.map((x, i) => [x.t, i]));
  const tend = c.map((x) => { const k = dm.get(Math.floor(x.t / DAY) * DAY - DAY); return k >= 50 ? (dc[k] > de[k] ? 1 : -1) : 0; });
  const vwap = [], hora = c.map((x) => new Date(x.t).getUTCHours());
  let pv = 0, vv = 0;
  for (let i = 0; i < c.length; i++) { if (i === 0 || Math.floor(c[i].t / DAY) !== Math.floor(c[i - 1].t / DAY)) { pv = 0; vv = 0; } const tp = (c[i].h + c[i].l + c[i].c) / 3; pv += tp * (v[i] || 1); vv += v[i] || 1; vwap.push(pv / vv); }
  const X = { c, cl, v, tend, vwap, hora, a: atr(c, 14), s5: sma(cl, 5), r2: rsi(cl, 2), r14: rsi(cl, 14), vm: sma(v, 20) };
  for (const n of [12, 24, 48]) { X['hh' + n] = highestPrev(hi, n); X['ll' + n] = lowestPrev(lo, n); }
  return X;
}
const lado = (X, i, d) => X.tend[i] === d; // ¿la tendencia del día deja operar en ese lado?
// Reglas: cada una devuelve una función (X) => (i) => señal | null, con la señal en el cierre de la vela i
const F = [];
const add = (fam, nombre, mk) => F.push({ fam, nombre, mk });
// 1. Ruptura de máximos/mínimos de n velas a favor de la tendencia del día
for (const n of [12, 24, 48]) for (const k of [1, 2]) for (const rr of [1.5, 2, 3])
  add('Ruptura', `Ruptura ${n} h, stop ${k} ATR, ${rr}:1`, (X) => (i) => {
    for (const d of [1, -1]) if (lado(X, i, d) && (d > 0 ? X.cl[i] > X['hh' + n][i] && X.cl[i - 1] <= X['hh' + n][i - 1] : X.cl[i] < X['ll' + n][i] && X.cl[i - 1] >= X['ll' + n][i - 1]))
      return { lado: d, stopDist: k * X.a[i], tpDist: rr * k * X.a[i], max: 24 };
    return null;
  });
// 2. Apertura de Nueva York: rango de la vela de las 13 UTC, ruptura entre las 14 y las 18, cierra a las 20
for (const filtro of [true, false]) for (const rr of [1, 2])
  add('Apertura NY', `Ruptura de la 1.ª hora de Nueva York${filtro ? ' a favor' : ''}, ${rr}:1`, (X) => { const r = []; return (i) => {
    const h = X.hora[i]; if (h === 13) r[Math.floor(X.c[i].t / DAY)] = [X.c[i].h, X.c[i].l];
    const g = r[Math.floor(X.c[i].t / DAY)]; if (!g || h < 14 || h > 18) return null;
    for (const d of [1, -1]) if ((!filtro || lado(X, i, d)) && (d > 0 ? X.cl[i] > g[0] && X.cl[i - 1] <= g[0] : X.cl[i] < g[1] && X.cl[i - 1] >= g[1])) {
      const st = d > 0 ? X.cl[i] - g[1] : g[0] - X.cl[i]; if (!(st > 0)) return null;
      return { lado: d, stopDist: st, tpDist: rr * st, salir: (j) => X.hora[j] >= 20 };
    }
    return null; }; });
// 3. Rebote a favor de la tendencia: caída brusca de corto plazo dentro de una tendencia (y al revés en cortos)
for (const th of [10, 20]) for (const k of [1.5, 2.5])
  add('Rebote', `Rebote RSI 2 h < ${th}, stop ${k} ATR`, (X) => (i) => {
    for (const d of [1, -1]) if (lado(X, i, d) && (d > 0 ? X.r2[i] < th : X.r2[i] > 100 - th)) return { lado: d, stopDist: k * X.a[i], salir: (j) => (d > 0 ? X.cl[j] > X.s5[j] : X.cl[j] < X.s5[j]), max: 12 };
    return null;
  });
// 4. VWAP del día: en tendencia, el precio vuelve a cruzar su precio medio del día
for (const rr of [1.5, 2]) for (const k of [1, 1.5])
  add('VWAP', `Recupera el VWAP del día, stop ${k} ATR, ${rr}:1`, (X) => (i) => {
    if (X.hora[i] < 2 || X.hora[i] > 19) return null;
    for (const d of [1, -1]) if (lado(X, i, d) && (d > 0 ? X.cl[i] > X.vwap[i] && X.cl[i - 1] <= X.vwap[i - 1] : X.cl[i] < X.vwap[i] && X.cl[i - 1] >= X.vwap[i - 1]))
      return { lado: d, stopDist: k * X.a[i], tpDist: rr * k * X.a[i], salir: (j) => X.hora[j] >= 21 };
    return null;
  });
// 5. Vela de mucho volumen: seguirla (a favor de la tendencia) o ir en contra (agotamiento)
for (const m of [2, 3]) for (const modo of ['sigue', 'contra'])
  add('Volumen', `Vela con ${m}× volumen, ${modo === 'sigue' ? 'la sigue' : 'en contra'}`, (X) => (i) => {
    const x = X.c[i], r = x.h - x.l; if (!(X.v[i] > m * X.vm[i]) || !(r > 0) || Math.abs(x.c - x.o) < 0.6 * r) return null;
    let d = x.c > x.o ? 1 : -1; if (modo === 'contra') d = -d;
    if (modo === 'sigue' && !lado(X, i, d)) return null;
    return { lado: d, stopDist: Math.max(r, 0.5 * X.a[i]), tpDist: 2 * Math.max(r, 0.5 * X.a[i]), max: 12 };
  });
// 6. Vela envolvente a favor de la tendencia, stop al otro lado de las dos velas
for (const rr of [1.5, 2])
  add('Velas', `Envolvente a favor de la tendencia, ${rr}:1`, (X) => (i) => {
    const a = X.c[i - 1], b = X.c[i];
    for (const d of [1, -1]) if (lado(X, i, d) && (d > 0 ? a.c < a.o && b.c > b.o && b.c >= a.o && b.o <= a.c : a.c > a.o && b.c < b.o && b.c <= a.o && b.o >= a.c)) {
      const st = d > 0 ? b.c - Math.min(a.l, b.l) : Math.max(a.h, b.h) - b.c; if (!(st > 0.3 * X.a[i])) return null;
      return { lado: d, stopDist: st, tpDist: rr * st, max: 24 };
    }
    return null;
  });
// 7. La noche: compra al cierre de Nueva York (21 UTC) y vende a las 13 UTC (siempre / solo con tendencia / solo si NY bajó ese día)
for (const modo of ['siempre', 'tendencia', 'tras bajar'])
  add('Noche', `Compra a las 21 y vende a las 13 (${modo})`, (X) => (i) => {
    if (X.hora[i] !== 20) return null; // la vela de las 20 cierra a las 21
    if (modo === 'tendencia' && X.tend[i] !== 1) return null;
    if (modo === 'tras bajar') { const k = i - 7; if (!(k > 0 && X.hora[k] === 13 && X.cl[i] < X.c[k].o)) return null; }
    return { lado: 1, stopDist: 4 * X.a[i], salir: (j) => X.hora[j] === 12 };
  });
// 8. Momento del día: si desde ayer a las 21 hasta hoy a las 19 ha subido, compra las 2 últimas horas (y al revés)
add('Momento del día', 'Sigue la dirección del día en las 2 últimas horas', (X) => (i) => {
  if (X.hora[i] !== 18) return null; const k = i - 21;
  if (!(k > 0 && X.hora[k] === 21)) return null;
  const d = X.cl[i] > X.c[k].o ? 1 : -1;
  return { lado: d, stopDist: 2 * X.a[i], salir: (j) => X.hora[j] >= 20 };
});

// Azar: entra a una hora cualquiera (≈ 1 vez al día), mismo lado que la tendencia, stop 1,5 ATR, 2:1, como mucho 24 h
const azar = (seed) => (X) => { let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); return (i) => (rnd() < 1 / 24 && X.tend[i] ? { lado: X.tend[i], stopDist: 1.5 * X.a[i], tpDist: 3 * X.a[i], max: 24 } : null); };

const correr = (X, mk, coste, f, t) => operaciones(X.c, ((s) => (i) => (i > 50 ? s(i) : null))(mk(X)), coste, f, t);
const anyo = (f, t) => (Math.min(t, Date.now()) - f) / (365 * DAY);
const fmt = (r) => `${String(Math.round(r.eq)).padStart(5)} € (${String(Math.round(r.dd * 100)).padStart(2)} %)`;
const px = preparar((await loadCandles('PAXGUSDT', 'oro1h')).filter((x) => x.t >= D('2020-06-01')));
const gc = preparar(await loadCandles('GCF', '1h'));
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

for (const [nc, coste] of COSTES) {
  console.log(`\n===== COSTE ${nc} =====   1.000 € acaban en... (peor caída)   ${PER.map(([p]) => p).join(' | ')}`);
  const az = PER.map(([, f, t]) => med(Array.from({ length: 20 }, (_, s) => correr(px, azar(s + 1), coste, f, t).eq)));
  console.log(`  AL AZAR (mediana de 20 tiradas, ≈1 al día):${' '.repeat(26)}${az.map((x) => String(Math.round(x)).padStart(5) + ' €      ').join(' | ')}`);
  const filas = F.map((r) => ({ ...r, res: PER.map(([, f, t]) => correr(px, r.mk, coste, f, t)) }));
  const porAnyo = (r) => r.res.slice(0, 2).reduce((a, x) => a + x.ops, 0) / anyo(PER[0][1], PER[1][2]);
  const pasa = filas.filter((r) => r.res[0].eq > 1000 && r.res[1].eq > 1000 && porAnyo(r) >= 150);
  // lo mejor de cada familia (por estudio y prueba), para ver todas
  for (const fam of [...new Set(F.map((r) => r.fam))]) {
    const best = filas.filter((r) => r.fam === fam).sort((a, b) => Math.min(b.res[0].eq, b.res[1].eq) - Math.min(a.res[0].eq, a.res[1].eq))[0];
    console.log(`  ${pasa.includes(best) ? '✔' : ' '} ${(fam + ': ' + best.nombre).padEnd(66)} ${best.res.map(fmt).join(' | ')} · ${Math.round(porAnyo(best))} op/año`);
  }
  console.log(`  Pasan a examen (ganan en estudio y prueba, ≥150 op/año): ${pasa.length} de ${F.length}`);
  for (const r of pasa) {
    const g = correr(gc, r.mk, coste, D('2024-08-01'), Date.now());
    console.log(`     ${r.nombre.padEnd(52)} examen ${fmt(r.res[2])} · futuro del oro ago 2024–hoy ${fmt(g)} · ${Math.round(porAnyo(r))} op/año`);
  }
}
