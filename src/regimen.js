// Régimen del mercado en velas de 4 h de cada moneda, solo con datos anteriores (de node src/regimenes.js):
//   caida    precio bajo su media de 200 y cae más de un 15 % en 7 días (42 velas)
//   nervioso volatilidad (ATR) más de 1,5 veces su media del último mes
//   calma    se mueve en una dirección (eficiencia de 30 velas > 0,3)
//   lado     lo demás
// Un cambio de régimen solo cuenta tras 3 velas seguidas.
import { sma, ema, atr } from './indicators.js';

export function regimenes(c, u = {}) {
  const U = { caida: -0.15, velas: 42, nerv: 1.5, conf: 3, ...u };
  const cl = c.map((x) => x.c), e200 = ema(cl, 200), a = atr(c, 14), ap = a.map((x, i) => x / cl[i]), apm = sma(ap.map((x) => (Number.isFinite(x) ? x : 0)), 180);
  const m20 = sma(cl, 20), sd = cl.map((_, i) => { if (i < 19) return NaN; let s = 0; for (let k = i - 19; k <= i; k++) s += (cl[k] - m20[i]) ** 2; return Math.sqrt(s / 20); });
  const crudo = cl.map((x, i) => {
    if (i < 200) return null;
    if (x < e200[i] && x / cl[i - U.velas] - 1 < U.caida) return 'caida';
    if (ap[i] > U.nerv * apm[i]) return 'nervioso';
    let mov = 0; for (let k = i - 29; k <= i; k++) mov += Math.abs(cl[k] - cl[k - 1]);
    return Math.abs(x - cl[i - 30]) / mov > 0.3 ? 'calma' : 'lado';
  });
  const reg = []; let cur = null;
  for (let i = 0; i < cl.length; i++) { if (crudo[i] && crudo[i] !== cur && i >= U.conf - 1 && crudo.slice(i - U.conf + 1, i + 1).every((x) => x === crudo[i])) cur = crudo[i]; reg.push(cur ?? crudo[i]); }
  return { reg, a, m20, sd, cl, e200 };
}

// La estrategia de siempre, pero sin abrir nada nuevo en una moneda en caída libre (compras y ventas en corto)
export const sinCaidaLibre = (st, u) => ({
  ...st,
  prepare(candles, extra) { return { ...st.prepare(candles, extra), reg: regimenes(candles, u).reg }; },
  entry(i, d, c) { return d.reg[i] === 'caida' ? null : st.entry(i, d, c); },
});
