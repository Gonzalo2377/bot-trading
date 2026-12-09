// ¿Cuánto cuesta entrar unos minutos tarde? (la nube revisa cada hora, a los ~7 min, y GitHub a veces se retrasa)
// Para cada señal real de las estrategias (4h), mira el precio 1 minuto después del cierre de la vela
// frente a 7, 15 y 30 minutos después, medido en "R" (lo que arriesga cada operación).
//   node src/retraso.js
import { config } from '../config.js';
import { loadCandles, resample } from './candles.js';
import { make } from './intradia.js';
import { makeShort } from './ventas.js';
import { prepare } from './cartera.js';
import { loadContext, contextLookup } from './contexto.js';

const S = config.simulator;
const ctxAt = contextLookup(await loadContext());
const long = make(S.strategy.family, S.strategy.params);
const short = makeShort(S.short.strategy.family, S.short.strategy.params);
const SYMS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'];
const btc4 = resample(await loadCandles('BTCUSDT', '1h'), '1h', '4h');
const DELAYS = [7, 15, 30];
const res = { long: DELAYS.map(() => []), short: DELAYS.map(() => []) };
for (const sym of SYMS) {
  const m1 = await loadCandles(sym, '1m');
  const at = new Map(m1.map((c) => [c.t, c]));
  const c4 = resample(await loadCandles(sym, '1h'), '1h', '4h');
  for (const [side, st] of [['long', long], ['short', short]]) {
    const d = prepare(st, c4, { btc: btc4, ctxAt });
    for (let i = 201; i < c4.length - 1; i++) {
      const sig = st.entry(i, d, c4);
      if (!sig) continue;
      const t = c4[i].t + 4 * 36e5; // cierre de la vela de 4h
      const base = at.get(t)?.o; // entrar justo al cerrar
      if (!base) continue;
      DELAYS.forEach((m, k) => {
        const p = at.get(t + m * 6e4)?.o;
        if (p) res[side][k].push(((side === 'long' ? p - base : base - p) / sig.stopDist)); // >0 = entrar tarde sale más caro
      });
    }
  }
}
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
for (const side of ['long', 'short']) {
  console.log(`${side === 'long' ? 'Compras' : 'Ventas en corto'} (${res[side][0].length} señales):`);
  DELAYS.forEach((m, k) => console.log(`  entrar ${m} min tarde: cuesta de media ${(avg(res[side][k]) * 100).toFixed(1)} % de lo que se arriesga (≈ ${(avg(res[side][k]) * 5).toFixed(2)} € por operación con 5 € de riesgo)`));
}
