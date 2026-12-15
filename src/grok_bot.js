// EL BOT DEL VÍDEO «Le doy 200 $ a Grok Bot» (memecoins de Solana), en local y con DINERO FICTICIO.
// Seis agentes en cadena, como en el vídeo, con precios reales de GeckoTerminal (gratis, sin cuenta ni cartera):
//   SCOUT     mira las monedas nuevas que se van creando en Solana (de cualquier mercado) y vigila cada una sus primeros 45 min
//   FILTER    se queda con las que mueven 40.000 $ o más en la última hora (y tienen algo de dinero para comprar y vender)
//   ANALYST   las ordena de más a menos volumen y elige la primera que no tengamos
//   EXECUTOR  compra con el 10 % del dinero, contando comisión y deslizamiento
//   RISK      cada 20 s: vende si cae un 8 %; si llega a +15 %, la deja correr y vende si cae un 10 % desde lo más alto.
//             Si se llevan el dinero de la moneda (rug pull), vende por lo poco que quede.
//             Cada minuto pregunta a Jupiter cuánto daría de verdad por cada una: si nadie la compra, la da por perdida.
//             Si una moneda mueve menos de 10.000 $ en la última hora, la vende: está parada y podría quedarse atrapado.
//   LOGGER    lo apunta todo
// No toca dinero real: no hay cartera, ni claves, ni órdenes. Solo lee precios públicos.
//   node src/grok_bot.js      →  http://localhost:8790
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const API = 'https://api.geckoterminal.com/api/v2/networks/solana';
const DIR = path.join(ROOT, 'data', 'grok'), FILE = path.join(DIR, 'estado.json');
const PORT = Number(process.env.PORT) || 8790;
const REGLAS = { capital: 200, volMin: 40000, liqMin: 10000, parte: 0.1, stop: 0.08, activa: 0.15, cola: 0.1, comision: 0.0025, deslizBase: 0.003, gas: 0.01, vendenMin: 0.1, autoMax: 0.5, paresMax: 0.8, paradaVol: 10000 };
const AGENTES = {
  scout: 'Mira las monedas nuevas de Solana',
  filter: `Deja pasar las que mueven ≥ ${(REGLAS.volMin / 1000).toFixed(0)}.000 $ en 1 h`,
  analyst: 'Ordena por volumen y elige la primera',
  executor: 'Compra con el 10 % del dinero',
  risk: 'Stop −8 %; desde +15 %, vende si cae un 10 %',
  logger: 'Lo apunta todo',
};

const nuevo = () => ({
  inicio: Date.now(), cash: REGLAS.capital, abiertas: {}, cerradas: [], curva: [[Date.now(), REGLAS.capital]], mensajes: [],
  vistos: {}, pasan: {}, watch: {}, comisiones: 0, deslizamiento: 0, pausado: false, agentes: Object.fromEntries(Object.keys(AGENTES).map((k) => [k, { t: 0, txt: 'Esperando…' }])), reglas: REGLAS,
});
let E;
try { E = JSON.parse(await fs.readFile(FILE, 'utf8')); } catch { E = nuevo(); }
E.nmsg ||= 0; for (const m of [...E.mensajes].reverse()) m.n ||= ++E.nmsg; // cada mensaje con su número, para que la web solo pida los nuevos
E.prox = { scan: 0, risk: 0 }; E.fase = '';
const guardar = () => fs.mkdir(DIR, { recursive: true }).then(() => fs.writeFile(FILE, JSON.stringify(E)));

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function pedir(url) {
  for (let k = 0; k < 3; k++) {
    try {
      const r = await fetch(url, { headers: { Accept: 'application/json' } });
      if (r.ok) return await r.json();
      if (r.status === 429) { await espera(20000); continue; }
    } catch {}
    await espera(3000);
  }
  return null;
}
const usd = (x) => (x >= 0 ? '' : '−') + Math.abs(x).toFixed(2) + ' $';
function decir(agente, texto, tipo = '') {
  E.agentes[agente] = { t: Date.now(), txt: texto };
  E.mensajes.unshift({ n: ++E.nmsg, t: Date.now(), agente, texto, tipo });
  if (E.mensajes.length > 1500) E.mensajes.length = 1500;
}
// Lo que de verdad se cobraría al vender: en un mercado tipo Uniswap, si dentro hay poco dinero, vender hunde el precio
// (con Q dólares en el lado del SOL y una venta que vale V a precio de ahora, se reciben Q·V/(Q+V))
const cobrable = (v, liq) => { const q = Math.max(liq, 0) / 2; return q > 0 ? (q * v) / (q + v) : 0; };
const valor = () => E.cash + Object.values(E.abiertas).reduce((a, p) => a + cobrable(p.qty * p.ultimo, p.liq ?? 1e12), 0);
const VIGILA = 45 * 60000; // cuánto tiempo se vigila cada moneda nueva
const RUG = 1000; // si a una moneda le quedan menos de 1.000 $ dentro, se han llevado el dinero
// Un precio que se multiplica por más de 10 en 20 segundos no es creíble: suele ser una trampa que infla su precio sin que nadie pueda vender.
// Al arrancar se arreglan las operaciones que se lo creyeron: su pico falso sale del gráfico, y lo cobrado se recalcula con el último precio bueno.
const SALTO = 10;
for (const op of [...E.cerradas].reverse()) {
  const k = (op.hist || []).findIndex(([, x], i, a) => i > 0 && x > a[i - 1][1] * SALTO); if (k < 0) continue;
  const bueno = op.hist[k - 1][1], desde = op.hist[k][0], malo = op.salida, antes = op.recibido;
  const compra = E.mensajes.find((m) => m.agente === 'executor' && Math.abs(m.t - op.abierta) < 2000 && m.texto.includes(op.nombre))?.texto.match(/comisión ([\d.]+) \$, deslizamiento ([\d.]+) \$/);
  const qty = (op.invertido - (compra ? +compra[1] + +compra[2] : op.invertido * 0.0065)) / op.entrada; // lo que compró de verdad
  const previo = E.curva.filter(([t]) => t < desde).at(-1)?.[1];
  if (previo != null) for (const c of E.curva) if (c[0] >= desde && c[0] < op.cerrada) c[1] = previo;
  const liq = +op.motivo.match(/le quedan ([\d.]+) \$/)?.[1], v = qty * bueno;
  const bruto = Number.isFinite(liq) ? cobrable(v, liq) * (1 - REGLAS.deslizBase) : v * (1 - REGLAS.deslizBase), neto = Math.max(0, bruto - Math.min(bruto, bruto * REGLAS.comision + REGLAS.gas));
  const dif = neto - antes; E.cash += dif; for (const c of E.curva) if (c[0] >= op.cerrada) c[1] += dif;
  E.deslizamiento = Math.max(0, E.deslizamiento - ((qty * malo - antes) - (v - neto)));
  op.recibido = neto; op.resultado = neto - op.invertido; op.salida = bueno;
  op.hist = op.hist.slice(0, k).concat([[op.cerrada, bueno]]); op.pico = Math.max(...op.hist.map(([, x]) => x));
  const pc = ((op.resultado / op.invertido) * 100).toFixed(1), s = op.resultado >= 0 ? '+' : '';
  if (op.pico < op.entrada * 1.15) E.mensajes = E.mensajes.filter((m) => !(m.agente === 'risk' && m.t >= desde && m.t < op.cerrada && m.texto.startsWith(op.nombre + ' ya va +15 %')));
  for (const m of E.mensajes) if (Math.abs(m.t - op.cerrada) < 2000 && m.texto.includes(op.nombre)) {
    if (m.agente === 'risk') m.texto = `${op.nombre}: ${op.motivo}. Vendo a ${bueno.toPrecision(4)} $ y por falta de dinero dentro solo cobro ${usd(neto)} (${s}${pc} %).`;
    if (m.agente === 'logger') m.texto = `Apunto la venta de ${op.nombre}: ${s}${usd(op.resultado)} tras comisiones y deslizamiento.`;
  }
}
// RugCheck (gratis) revisa si el creador puede llevarse el dinero o si unas pocas carteras tienen casi todas las monedas.
// Devuelve los peligros en palabras sencillas; null si no ha podido revisarla. 'Poco dinero dentro' no cuenta: eso ya se mira aparte.
const PELIGROS = {
  'Large Amount of LP Unlocked': 'el creador puede sacar el dinero del mercado', 'Single holder ownership': 'una sola cartera tiene muchísimas monedas',
  'Top 10 holders high ownership': 'diez carteras tienen casi todas', 'High ownership': 'unos pocos dueños tienen casi todas',
  'Mint Authority still enabled': 'el creador puede fabricar más monedas', 'Freeze Authority still enabled': 'el creador puede congelar las monedas de los demás',
};
async function rugcheck(token) {
  try {
    const r = await fetch(`https://api.rugcheck.xyz/v1/tokens/${token}/report/summary`, { signal: AbortSignal.timeout(12000) });
    if (!r.ok) return null;
    const j = await r.json();
    return [...new Set((j.risks || []).filter((x) => x.level === 'danger' && x.name !== 'Low Liquidity').map((x) => PELIGROS[x.name] || x.name.toLowerCase()))];
  } catch { return null; }
}

// Volumen falso: en sus últimas ~300 operaciones, cuánto dinero son una compra y una venta de casi la misma cantidad (±2 %)
// en menos de 5 segundos, y cuánto de eso lo hace la misma cartera consigo misma. Las monedas con movimiento real dan 0-10 %;
// las trampas que hemos visto, 77-100 %. Devuelve null si no hay datos.
async function autocompra(pool) {
  const j = await pedir(`${API}/pools/${pool}/trades`); if (!j?.data) return null;
  const T = j.data.map(({ attributes: a }) => ({ t: Date.parse(a.block_timestamp), k: a.kind, v: +a.volume_in_usd, w: a.tx_from_address })).filter((x) => x.v > 1).sort((a, b) => a.t - b.t);
  if (T.length < 50) return null;
  const usado = new Set(); let tot = 0, par = 0, mismo = 0;
  for (const x of T) tot += x.v;
  for (let i = 0; i < T.length; i++) {
    if (usado.has(i)) continue;
    for (let k = i + 1; k < T.length && T[k].t - T[i].t <= 5000; k++) {
      if (usado.has(k) || T[k].k === T[i].k || Math.abs(T[k].v - T[i].v) > 0.02 * Math.max(T[i].v, T[k].v)) continue;
      usado.add(i); usado.add(k); par += T[i].v + T[k].v; if (T[i].w === T[k].w) mismo += T[i].v + T[k].v; break;
    }
  }
  return { pares: par / tot, mismo: mismo / tot };
}

// Monedas copia: cuando una moneda tiene tirón, salen otras con el mismo nombre (DOF, 14/12: la falsa estuvo 6 h quieta y se llevaron el dinero).
// Busca en DexScreener (no gasta turnos de GeckoTerminal) otras monedas de Solana con el mismo símbolo. Si alguna tiene 3 veces más dinero dentro
// que esta, y ese dinero es de verdad (mueve en 24 h al menos el 10 % de lo que tiene dentro), esta es la copia. Sin datos, no veta.
const simbolo = (s) => String(s || '').trim().replace(/^\$/, '').toLowerCase();
async function copia(c, real) {
  try {
    const r = await fetch(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(c.nombre)}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const por = {};
    for (const p of (await r.json()).pairs || []) {
      if (p.chainId !== 'solana' || simbolo(p.baseToken?.symbol) !== simbolo(c.nombre)) continue;
      const t = (por[p.baseToken.address] ||= { liq: 0, vol: 0 }); t.liq += +p.liquidity?.usd || 0; t.vol += +p.volume?.h24 || 0;
    }
    const mia = Math.max(real || 0, por[c.id]?.liq || 0);
    const otra = Object.entries(por).filter(([k, t]) => k !== c.id && t.liq >= mia * 3 && t.liq >= REGLAS.liqMin && t.vol >= t.liq * 0.1).sort((a, b) => b[1].liq - a[1].liq)[0];
    return otra ? { liq: otra[1].liq, mia } : null;
  } catch { return null; }
}

// Deslizamiento en un mercado tipo Uniswap: cuanto más grande es la compra frente al dinero del mercado, peor precio
const desliz = (inv, liq) => REGLAS.deslizBase + inv / Math.max(liq / 2, 1);

function vender(p, precio, motivo) {
  const v = p.qty * precio, bruto = cobrable(v, p.liq) * (1 - REGLAS.deslizBase), fee = Math.min(bruto, bruto * REGLAS.comision + REGLAS.gas), sl = v - bruto;
  const neto = bruto - fee;
  E.cash += neto; E.comisiones += fee; E.deslizamiento += sl;
  const op = { pool: p.pool, hist: (p.hist || []).filter((_, i, a) => i % Math.ceil(a.length / 60) === 0 || i === a.length - 1).concat([[Date.now(), precio]]), id: p.id, nombre: p.nombre, entrada: p.entrada, salida: precio, invertido: p.invertido, recibido: neto, resultado: neto - p.invertido, pico: p.pico, abierta: p.t, cerrada: Date.now(), motivo };
  E.cerradas.unshift(op); if (E.cerradas.length > 3000) E.cerradas.length = 3000;
  delete E.abiertas[p.id];
  decir('risk', `${p.nombre}: ${motivo}. Vendo a ${precio.toPrecision(4)} $${sl > v * 0.05 ? ` y por falta de dinero dentro solo cobro ${usd(neto)}` : ''} (${op.resultado >= 0 ? '+' : ''}${((op.resultado / p.invertido) * 100).toFixed(1)} %).`, op.resultado >= 0 ? 'bien' : 'mal');
  decir('logger', `Apunto la venta de ${p.nombre}: ${op.resultado >= 0 ? '+' : ''}${usd(op.resultado)} tras comisiones y deslizamiento.`);
}

// Cada minuto: Scout → Filter → Analyst → Executor
async function cadena() {
  if (E.pausado) return;
  // 1) Las monedas recién creadas en Solana (unas 7 por minuto: la primera página cubre los últimos ~3 min)
  const j = await pedir(`${API}/new_pools?page=1`);
  if (!j) return decir('scout', 'GeckoTerminal no responde; lo intento en un minuto.', 'mal');
  E.watch ||= {};
  let nuevas = 0;
  for (const x of j.data) {
    const a = x.attributes;
    if (!E.watch[a.address]) nuevas++;
    E.watch[a.address] = { token: x.relationships.base_token.data.id.replace(/^solana_/, ''), dex: x.relationships.dex.data.id, nombre: a.name.replace(/ \/ .*$/, ''), creada: Date.parse(a.pool_created_at) };
  }
  // 2) Cada una se vigila sus primeros 45 minutos: es cuando las que tienen tirón mueven más dinero
  for (const [k, w] of Object.entries(E.watch)) if (Date.now() - w.creada > VIGILA) delete E.watch[k];
  const ids = Object.keys(E.watch).slice(-450), pools = [];
  for (let k = 0; k < ids.length; k += 30) {
    await espera(2200);
    const r = await pedir(`${API}/pools/multi/${ids.slice(k, k + 30).join(',')}`);
    for (const x of r?.data || []) {
      const a = x.attributes, w = E.watch[a.address]; if (!w) continue;
      pools.push({ id: w.token, pool: a.address, dex: w.dex, nombre: w.nombre, precio: +a.base_token_price_usd, vol: +a.volume_usd.h1, liq: +a.reserve_in_usd, cambio: +a.price_change_percentage.h1, creada: w.creada, compran: +a.transactions?.h1?.buyers || 0, venden: +a.transactions?.h1?.sellers || 0 });
    }
  }
  if (!pools.length) return decir('scout', 'GeckoTerminal no responde; lo intento en un minuto.', 'mal');
  for (const p of pools) E.vistos[p.id] = 1;
  const dex = {}; for (const p of pools) dex[p.dex] = (dex[p.dex] || 0) + 1;
  decir('scout', `${nuevas} monedas nuevas en Solana desde la última vuelta. Vigilo las ${pools.length} creadas en los últimos 45 min (${Object.entries(dex).sort((a, b) => b[1] - a[1]).map(([d, n]) => `${d} ${n}`).join(', ')}).`);
  const ok = pools.filter((p) => p.vol >= REGLAS.volMin && p.liq >= REGLAS.liqMin && p.precio > 0);
  const sinLiq = pools.filter((p) => p.vol >= REGLAS.volMin && p.liq < REGLAS.liqMin).length;
  for (const p of ok) E.pasan[p.id] = 1;
  decir('filter', `${ok.length} pasan: más de 40.000 $ en la última hora.${sinLiq ? ` Descarto ${sinLiq} con mucho volumen pero casi sin dinero dentro (no se podría vender).` : ''}`);
  const cand = ok.filter((p) => !E.abiertas[p.id]).sort((a, b) => b.vol - a.vol);
  if (!cand.length) return decir('analyst', ok.length ? 'Las que pasan ya las tenemos compradas.' : 'No me ha llegado ninguna: espero a la siguiente vuelta.');
  // El Analyst pasa la que más mueve; si Risk la veta, pasa la siguiente (hasta 3 por vuelta)
  let elegida = null;
  for (const c of cand.slice(0, 3)) {
    decir('analyst', `La que más mueve${elegida === false ? ' de las que quedan' : ''} es ${c.nombre}: ${Math.round(c.vol).toLocaleString('es-ES')} $ en 1 h (${c.cambio >= 0 ? '+' : ''}${c.cambio.toFixed(0)} % en 1 h). Se la paso al Executor.`);
    elegida = false;
    // Trampa: muchos compran y casi nadie consigue vender (suele ser una moneda que solo deja comprar)
    if (c.compran >= 50 && c.venden < c.compran * REGLAS.vendenMin) { decir('risk', `Veto la compra de ${c.nombre}: en la última hora han comprado ${c.compran} personas y solo han vendido ${c.venden}. Casi nadie consigue vender: suele ser una trampa.`, 'mal'); continue; }
    // Volumen falso: las mismas carteras comprándose y vendiéndose a sí mismas para salir arriba en la lista
    const ac = await autocompra(c.pool);
    if (ac && (ac.mismo >= REGLAS.autoMax || ac.pares >= REGLAS.paresMax)) { decir('risk', ac.mismo >= REGLAS.autoMax
      ? `Veto la compra de ${c.nombre}: el ${Math.round(ac.mismo * 100)} % de lo que mueve son las mismas carteras comprándose y vendiéndose a sí mismas. Su volumen es falso.`
      : `Veto la compra de ${c.nombre}: el ${Math.round(ac.pares * 100)} % de lo que mueve son compras y ventas idénticas en el mismo instante. Su volumen es falso.`, 'mal'); continue; }
    // El dinero que hay de verdad en la moneda sumando todos sus mercados: los datos de un mercado pueden estar viejos
    // (p. ej. el de pump.fun justo cuando la moneda se gradúa y se muda a otro, o cuando se lo han llevado)
    const tk = await pedir(`${API}/tokens/multi/${c.id}`), real = +tk?.data?.[0]?.attributes?.total_reserve_in_usd;
    if (!(real >= REGLAS.liqMin)) { decir('risk', `Veto la compra de ${c.nombre}: dice tener ${usd(c.liq)} dentro, pero de verdad le quedan ${Number.isFinite(real) ? usd(real) : 'no se sabe'}.`, 'mal'); continue; }
    // Copia: otra moneda con el mismo nombre y mucho más dinero dentro (de verdad: que también se mueva). Si la hay, esta es la imitación.
    const cp = await copia(c, real);
    if (cp) { decir('risk', `Veto la compra de ${c.nombre}: es una copia. Hay otra moneda que se llama igual con ${Math.round(cp.liq).toLocaleString('es-ES')} $ dentro, y esta solo tiene ${Math.round(cp.mia).toLocaleString('es-ES')} $.`, 'mal'); continue; }
    // RugCheck: si no la puede revisar o ve algún peligro grave, no se compra
    const rc = await rugcheck(c.id);
    if (!rc) { decir('risk', `Veto la compra de ${c.nombre}: RugCheck no ha podido revisarla y sin revisar no compro.`, 'mal'); continue; }
    if (rc.length) { decir('risk', `Veto la compra de ${c.nombre}: según RugCheck, ${rc.join('; ')}.`, 'mal'); continue; }
    decir('risk', `RugCheck no ve peligros graves en ${c.nombre}: adelante.`, 'bien');
    elegida = c; break;
  }
  if (!elegida) return;
  const eq = valor(), inv = eq * REGLAS.parte;
  if (E.cash < inv) return decir('executor', `Sin dinero libre: hace falta ${usd(inv)} y quedan ${usd(E.cash)}. Espero a que se cierre alguna.`);
  const s = desliz(inv, elegida.liq), fee = inv * REGLAS.comision + REGLAS.gas, sl = inv * s, dentro = inv - fee - sl;
  E.cash -= inv; E.comisiones += fee; E.deslizamiento += sl;
  E.abiertas[elegida.id] = { id: elegida.id, token: elegida.id, pool: elegida.pool, nombre: elegida.nombre, entrada: elegida.precio, qty: dentro / elegida.precio, invertido: inv, pico: elegida.precio, ultimo: elegida.precio, liq: elegida.liq, t: Date.now(), hist: [[Date.now(), elegida.precio]] };
  decir('executor', `Compro ${usd(inv)} de ${elegida.nombre} a ${elegida.precio.toPrecision(4)} $ (comisión ${usd(fee)}, deslizamiento ${usd(sl)}).`, 'compra');
  decir('logger', `Apunto la compra de ${elegida.nombre}. Abiertas: ${Object.keys(E.abiertas).length}.`);
}

// VENTA REAL: cada minuto pregunta a Jupiter cuánto se recibiría de verdad vendiendo cada moneda abierta. GeckoTerminal a veces
// se queda con los datos del último momento con vida (precio y dinero dentro congelados): así una moneda muerta (CCB) parecía
// valer lo mismo que al comprarla. Si dos veces seguidas no hay a quién vendérsela, o darían menos del 10 % de lo que dice
// GeckoTerminal, se da por perdida y se vende por lo que dé Jupiter.
const JUP = 'https://lite-api.jup.ag', SOL = 'So11111111111111111111111111111111111111112';
async function jup(url) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(10000) }); return { status: r.status, j: r.ok ? await r.json() : null }; } catch { return { status: 0, j: null }; }
}
async function ventaReal(p) {
  if (Date.now() - (p.jupT || 0) < 60000) return;
  p.jupT = Date.now();
  if (p.dec == null) { const { j } = await jup(`${JUP}/tokens/v2/search?query=${p.token || p.id}`); const d = j?.find?.((x) => x.id === (p.token || p.id))?.decimals; if (d == null) return; p.dec = d; }
  const { j: pj } = await jup(`${JUP}/price/v3?ids=${SOL}`), sol = +pj?.[SOL]?.usdPrice; if (!(sol > 0)) return;
  const { status, j } = await jup(`${JUP}/swap/v1/quote?inputMint=${p.token || p.id}&outputMint=${SOL}&amount=${BigInt(Math.floor(p.qty * 10 ** p.dec))}&slippageBps=1500`);
  if (status !== 400 && !j?.outAmount) return; // Jupiter no responde: lo intento en el próximo minuto
  const real = status === 400 ? 0 : (Number(j.outAmount) / 1e9) * sol, dice = cobrable(p.qty * p.ultimo, p.liq ?? 1e12);
  if (real >= dice * 0.1) { p.malJup = 0; return; }
  if ((p.malJup = (p.malJup || 0) + 1) < 2) return;
  vender(p, real / p.qty, status === 400 ? 'nadie la compra: Jupiter no encuentra a quién vendérsela (GeckoTerminal tenía el precio congelado). Era una trampa'
    : `nadie la compra: Jupiter solo daría ${usd(real)} por ella y GeckoTerminal decía ${usd(dice)} (tenía el precio congelado). Era una trampa`);
}

// MONEDAS PARADAS: las que ya casi no mueven dinero suben tan despacio que nunca tocan el stop, y el bot se quedaba días con ellas.
// Cada minuto mira en DexScreener (no gasta turnos de GeckoTerminal) cuánto ha movido cada abierta en la última hora, sumando todos sus
// mercados. Si dos veces seguidas es menos de 10.000 $, la vende. Sin datos, no vende. La primera hora no se mira: aún no hay una hora entera.
let paradaT = 0;
async function paradas() {
  if (Date.now() - paradaT < 60000) return;
  paradaT = Date.now();
  for (const p of Object.values(E.abiertas)) {
    if (Date.now() - p.t < 3600000) continue;
    let v;
    try {
      // token-pairs da todos los mercados de la moneda (tokens/v1 solo da uno, y a veces no es el que más mueve)
      const r = await fetch(`https://api.dexscreener.com/token-pairs/v1/solana/${p.id}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) continue;
      const M = await r.json();
      if (!M.some((x) => x.pairAddress === p.pool)) continue; // si falta el mercado donde la compramos, el dato está incompleto
      v = M.reduce((t, x) => t + (+x.volume?.h1 || 0), 0);
    } catch { continue; }
    if (v >= REGLAS.paradaVol) { p.parada = 0; continue; }
    if ((p.parada = (p.parada || 0) + 1) < 2) continue;
    vender(p, p.ultimo, `está parada: solo ha movido ${Math.round(v).toLocaleString('es-ES')} $ en la última hora`);
  }
}

// Cada 20 s: Risk vigila las abiertas con su precio de ahora
async function vigilar() {
  const ids = Object.keys(E.abiertas), antes = E.cerradas.length;
  // Las nuevas se siguen por la moneda (precio y dinero dentro sumando todos sus mercados, también si se gradúa); las de antes, por su mercado
  const porToken = ids.filter((id) => E.abiertas[id].token), porPool = ids.filter((id) => !E.abiertas[id].token);
  const lotes = [];
  for (let k = 0; k < porToken.length; k += 30) lotes.push(['tokens', porToken.slice(k, k + 30)]);
  for (let k = 0; k < porPool.length; k += 30) lotes.push(['pools', porPool.slice(k, k + 30)]);
  for (const [tipo, lote] of lotes) {
    const j = await pedir(`${API}/${tipo}/multi/${lote.join(',')}`);
    if (!j) continue;
    for (const x of j.data) {
      const a = x.attributes, p = E.abiertas[a.address]; if (!p) continue;
      const precio = +(tipo === 'tokens' ? a.price_usd : a.base_token_price_usd); if (!(precio > 0)) continue;
      const liq = +(tipo === 'tokens' ? a.total_reserve_in_usd : a.reserve_in_usd);
      if (Number.isFinite(liq)) p.liq = liq;
      const salto = p.ultimo > 0 && precio > p.ultimo * SALTO; // no me lo creo: sigo con el último precio bueno
      if (p.liq < RUG) { vender(p, salto ? p.ultimo : precio, `se han llevado el dinero de la moneda (le quedan ${usd(p.liq)} dentro): era una trampa`); continue; }
      if (salto) { if (!p.avisoSalto) { p.avisoSalto = true; decir('risk', `${p.nombre}: dice que vale ${(precio / p.ultimo).toFixed(0)} veces más en 20 s. No me lo creo: suele ser una trampa. Sigo con el precio de antes.`, 'mal'); } continue; }
      p.ultimo = precio;
      (p.hist ||= [[p.t, p.entrada]]).push([Date.now(), precio]); if (p.hist.length > 270) p.hist.splice(1, 1); // 90 min de precios para su minigráfico
      const activa = p.pico >= p.entrada * (1 + REGLAS.activa);
      if (!activa && precio <= p.entrada * (1 - REGLAS.stop)) vender(p, precio, 'cae un 8 %');
      else if (activa && precio <= p.pico * (1 - REGLAS.cola)) vender(p, precio, `cae un 10 % desde lo más alto (+${((p.pico / p.entrada - 1) * 100).toFixed(0)} %)`);
      else if (precio > p.pico) { if (!activa && precio >= p.entrada * (1 + REGLAS.activa)) decir('risk', `${p.nombre} ya va +15 %: la dejo correr.`, 'bien'); p.pico = precio; }
    }
  }
  for (const p of Object.values(E.abiertas)) await ventaReal(p);
  await paradas();
  E.curva.push([Date.now(), +valor().toFixed(4)]);
  if (E.curva.length > 20000) E.curva.splice(1, 2);
  if (E.cerradas.length === antes) E.agentes.risk = { t: Date.now(), txt: ids.length ? `Vigilo ${ids.length} abierta${ids.length > 1 ? "s" : ""} cada 20 s: ninguna ha tocado el stop.` : "Nada abierto que vigilar." };
  await guardar();
}

(async function bucle() { while (true) { E.fase = 'cadena'; try { await cadena(); } catch (e) { decir('logger', 'Error en la cadena: ' + e.message, 'mal'); } E.fase = ''; E.prox.scan = Date.now() + 60000; await espera(60000); } })();
(async function bucle2() { while (true) { try { await vigilar(); } catch (e) { decir('logger', 'Error vigilando: ' + e.message, 'mal'); } E.prox.risk = Date.now() + 20000; await espera(20000); } })();

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  // La web pide solo lo nuevo: puntos del saldo después de 'desde', mensajes después del número 'n' y operaciones cerradas después de 'desde'
  if (u.pathname === '/estado') {
    const desde = +u.searchParams.get('desde') || 0, n = +u.searchParams.get('n') || 0, eq = valor(), c = E.cerradas;
    const { curva, mensajes, cerradas, vistos, pasan, abiertas, ...resto } = E;
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
      ...resto, vistos: Object.keys(vistos).length, pasan: Object.keys(pasan).length, valor: eq, ahora: Date.now(), descripcion: AGENTES, reinicio: desde && desde < E.inicio,
      curva: desde && desde >= E.inicio ? curva.filter(([t]) => t > desde) : curva,
      mensajes: mensajes.filter((m) => m.n > n || (desde && desde < E.inicio)).slice(0, 400),
      cerradas: desde && desde >= E.inicio ? cerradas.filter((x) => x.cerrada > desde) : cerradas,
      aciertos: c.filter((x) => x.resultado > 0).length, fallos: c.filter((x) => x.resultado <= 0).length, cerrado: c.reduce((a, x) => a + x.resultado, 0),
      abiertas: Object.values(abiertas),
    }));
  }
  if (req.method === 'POST' && u.pathname === '/pausa') { E.pausado = !E.pausado; decir('logger', E.pausado ? 'Bot en pausa: no compra nada nuevo (Risk sigue vigilando).' : 'Bot en marcha otra vez.'); await guardar(); return res.writeHead(204).end(); }
  if (req.method === 'POST' && u.pathname === '/reiniciar') { E = { ...nuevo(), nmsg: E.nmsg, prox: E.prox, fase: '', watch: E.watch || {} }; /* sigue vigilando las monedas nuevas que ya tenía */ decir('logger', 'Empieza de nuevo con 200 $ ficticios.'); await guardar(); return res.writeHead(204).end(); }
  if (u.pathname === '/' || u.pathname === '/index.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await fs.readFile(path.join(ROOT, 'src', 'grok.html')));
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`Bot del vídeo (dinero ficticio): http://localhost:${PORT}`));
if (!E.mensajes.length) decir('logger', 'Empieza con 200 $ ficticios. Nada de dinero real.');
