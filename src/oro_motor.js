// Motores de backtest de una sola serie (oro): exposición y operaciones con stop/objetivo. Los usan src/oro_bot.js y src/oro_diario.js.
const DAY = 864e5;
// ---------- Motor 1: exposición (0 = fuera, 1 = dentro, −1 = en corto), decidida al cierre y aplicada en la apertura siguiente ----------
export function exposicion(c, pos, coste, from, to) {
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
export function operaciones(c, senal, coste, from, to) {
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

