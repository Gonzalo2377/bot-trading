// LA ESTRATEGIA DEL VÍDEO «Le doy 200 $ a un bot para que haga trading» (memecoins de Solana), con dinero ficticio:
//   1. Mira las monedas que ya se han "graduado" en pump.fun (las que pasan a su mercado PumpSwap).
//   2. Se queda con las que mueven 40.000 $ o más en la última hora.
//   3. Compra la que más mueve (10 % del dinero en cada compra, una nueva cada 5 minutos si hay dinero).
//   4. Vende si cae un 8 %. Si llega a +15 %, la deja correr y vende cuando cae un 10 % desde lo más alto.
// Datos: GeckoTerminal (gratis): las 200 monedas de PumpSwap con más volumen en 24 h y sus velas de 1 minuto (~33 h).
// Se compara con elegir AL AZAR entre las que pasan el filtro. Tramos de 8 horas, como en el vídeo.
//   node src/memecoins.js           (baja los datos, ~15 min la primera vez, y simula)
//   node src/memecoins.js --sin-bajar
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const DIR = path.join(ROOT, 'data', 'memes'), API = 'https://api.geckoterminal.com/api/v2/networks/solana';
const M = 6e4;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function pedir(url) {
  for (let k = 0; k < 6; k++) {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (r.ok) { await espera(2200); return r.json(); }
    await espera(r.status === 429 ? 30000 : 5000);
  }
  throw new Error('GeckoTerminal no responde: ' + url);
}
await fs.mkdir(DIR, { recursive: true });
let pools;
if (!process.argv.includes('--sin-bajar')) {
  pools = [];
  for (let p = 1; p <= 10; p++) for (const x of (await pedir(`${API}/dexes/pumpswap/pools?page=${p}&sort=h24_volume_usd_desc`)).data) pools.push({ id: x.attributes.address, nombre: x.attributes.name, creada: x.attributes.pool_created_at });
  await fs.writeFile(path.join(DIR, 'universo.json'), JSON.stringify({ hora: Date.now(), pools }));
  let n = 0;
  for (const p of pools) {
    let velas = [], antes = '';
    for (let k = 0; k < 2; k++) {
      const j = await pedir(`${API}/pools/${p.id}/ohlcv/minute?aggregate=1&limit=1000&currency=usd${antes}`);
      const l = j.data.attributes.ohlcv_list; if (!l.length) break;
      velas.push(...l); antes = `&before_timestamp=${l.at(-1)[0]}`;
      if (l.length < 1000) break;
    }
    velas = [...new Map(velas.map((v) => [v[0], v])).values()].sort((a, b) => a[0] - b[0]).map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v }));
    await fs.writeFile(path.join(DIR, p.id + '.json'), JSON.stringify(velas));
    if (++n % 20 === 0) console.log(`  bajadas ${n} de ${pools.length}`);
  }
} else pools = JSON.parse(await fs.readFile(path.join(DIR, 'universo.json'), 'utf8')).pools;

// Velas por moneda, minuto a minuto, con el volumen de la última hora
const datos = [];
for (const p of pools) {
  let v; try { v = JSON.parse(await fs.readFile(path.join(DIR, p.id + '.json'), 'utf8')); } catch { continue; }
  const m = new Map(v.map((x) => [x.t, x])), vol = new Map();
  let s = 0, k = 0;
  for (let i = 0; i < v.length; i++) { s += v[i].v; while (v[k].t <= v[i].t - 60 * M) s -= v[k++].v; vol.set(v[i].t, s); }
  datos.push({ ...p, m, vol, velas: v });
}
const fin = Math.min(Date.now(), Math.max(...datos.map((d) => d.velas.at(-1)?.t || 0)));

function jugar(desde, hasta, coste, elegir) {
  let cash = 200, wins = 0, ops = 0;
  const abiertas = new Map(), ultimo = new Map();
  const valor = () => cash + [...abiertas.values()].reduce((a, p) => a + p.q * (ultimo.get(p.d.id) ?? p.e) * (1 - coste), 0);
  const cerrar = (p, px) => { const out = p.q * px * (1 - coste); cash += out; ops++; if (out > p.coste) wins++; abiertas.delete(p.d.id); };
  for (let t = desde; t < hasta; t += M) {
    for (const p of [...abiertas.values()]) {
      const x = p.d.m.get(t); if (!x) continue;
      ultimo.set(p.d.id, x.c);
      const stop = p.pk >= p.e * 1.15 ? p.pk * 0.9 : p.e * 0.92;
      if (x.l <= stop) { cerrar(p, Math.min(stop, x.o)); continue; }
      p.pk = Math.max(p.pk, x.h);
    }
    if ((t / M) % 5 === 0) {
      const eq = valor(), q = datos.filter((d) => !abiertas.has(d.id) && (d.vol.get(t) || 0) >= 40000 && d.m.get(t + M));
      if (q.length && cash >= eq * 0.1) {
        const d = elegir(q, t), x = d.m.get(t + M), inv = eq * 0.1;
        const e = x.o; cash -= inv;
        abiertas.set(d.id, { d, e, q: (inv * (1 - coste)) / e, pk: e, coste: inv });
      }
    }
  }
  return { fin: valor(), ops, wins, abiertas: abiertas.size };
}
const porVolumen = (q, t) => q.sort((a, b) => b.vol.get(t) - a.vol.get(t))[0];
const azar = (seed) => { let s = seed; return (q) => q[Math.floor(((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * q.length)]; };
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const hh = (t) => new Date(t).toISOString().slice(5, 16).replace('T', ' ');
console.log(`\n${datos.length} monedas graduadas con velas. Tramos de 8 h con 200 $ (horas UTC):`);
for (const coste of [0.005, 0.01, 0.02]) {
  console.log(`\n  Comisión + deslizamiento: ${(coste * 100).toFixed(1)} % por lado`);
  for (let a = fin - 24 * 60 * M; a + 8 * 60 * M <= fin; a += 4 * 60 * M) {
    const desde = Math.floor(a / (5 * M)) * 5 * M, hasta = desde + 8 * 60 * M;
    const r = jugar(desde, hasta, coste, porVolumen), az = Array.from({ length: 15 }, (_, s) => jugar(desde, hasta, coste, azar(s + 1)).fin);
    console.log(`    ${hh(desde)} → ${hh(hasta)}: 200 $ → ${r.fin.toFixed(0).padStart(4)} $ · ${r.ops} cerradas, acierta ${r.ops ? Math.round((r.wins / r.ops) * 100) : 0} %, ${r.abiertas} abiertas · al azar (mediana) ${med(az).toFixed(0)} $`);
  }
}
