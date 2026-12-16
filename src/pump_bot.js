// BOT PUMP: monedas de pump.fun (Solana) con 100 € FICTICIOS. Sustituye al bot del vídeo (grok_bot.js, que sigue guardado con su historial).
// No toca dinero real: no hay cartera, ni claves, ni órdenes. Solo lee datos públicos y gratis:
//   GeckoTerminal  monedas nuevas, monedas en tendencia y últimas operaciones
//   DexScreener    precio, volumen y dinero dentro
//   RugCheck       quién la creó, quién tiene las monedas y si pueden sacar el dinero
//   Jupiter        lo que se recibiría de verdad al comprar y al vender
//   Solana         si el creador o la mayor cartera empiezan a vender
//   Binance        a cuánto está Solana en euros
// Cómo trabaja:
//   1 RADAR    cada minuto busca monedas de pump.fun nuevas (90 min) y en tendencia; se queda con las que mueven 40.000 $ o más en 1 h
//   2 OLA      cada 15 s mira su precio. No compra arriba: espera a que caiga entre un 8 y un 40 % (un 15 % como
//              mínimo si tiene menos de 2 h, porque se mueven mucho más) y empiece a rebotar
//   3 ESCUDO   8 pruebas contra estafas; si falla una sola, no compra
//   4 CARTERA  compra con el 20 % del dinero, hasta 4 a la vez, y las vigila cada 5 s:
//              vende si cae un 12 %; desde +15 % la deja correr y vende si cae un 10 % desde lo más alto;
//              y sale si el creador vende, si nadie la compra o si se queda parada (menos de 10.000 $ en 1 h)
//   node src/pump_bot.js      →  http://localhost:8790
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const GT = 'https://api.geckoterminal.com/api/v2/networks/solana', DS = 'https://api.dexscreener.com', JUP = 'https://lite-api.jup.ag', RPC = 'https://api.mainnet-beta.solana.com';
const SOL = 'So11111111111111111111111111111111111111112';
const DIR = process.env.PUMP_DIR || path.join(ROOT, 'data', 'pump'), FILE = path.join(DIR, 'estado.json');
const PORT = Number(process.env.PORT) || 8790;
const MIN = 60000;
const REGLAS = {
  capital: 100, parte: 0.2, maxAbiertas: 4, gas: 0.01,
  volMin: 40000, liqMin: 15000, nuevaMax: 90, tendDura: 30, mcapMax: 20e6, // radar ($ y minutos)
  ventana: 30, baja: 0.08, joven: 120, bajaJoven: 0.15, hunde: 0.4, rebote: 0.04, recupera: 0.25, subidaMax: 2.5, // ola
  idaVuelta: 0.06, nota: 0.8, genteMin: 40, // escudo
  stop: 0.12, activa: 0.15, cola: 0.1, paradaVol: 10000, devVende: 0.05, descansa: 5, veta: 15, // cartera (minutos)
};
// Las pruebas del escudo, en el orden en que se ven en la web
const PRUEBAS = {
  original: 'No es una copia', mint: 'Nadie puede fabricar más', lp: 'El dinero está bloqueado', dev: 'Creador de fiar',
  holders: 'Bien repartida', insiders: 'Sin carteras amigas', volumen: 'Volumen real', venta: 'Se puede vender',
};

const nuevo = () => ({
  inicio: Date.now(), cash: REGLAS.capital, abiertas: [], cerradas: [], curva: [[Date.now(), REGLAS.capital]], mensajes: [], nmsg: 0,
  watch: {}, radar: {}, espera: {}, negra: {}, intentos: {}, escudo: null, revisadas: [], cuenta: { vistas: 0, revisadas: 0, vetadas: 0 }, vetos: {}, pausado: false, solEur: 0,
});
let E = null;
for (const f of [FILE, FILE + '.tmp']) if (!E) try { E = JSON.parse(await fs.readFile(f, 'utf8')); } catch {}
E ||= nuevo();

// Se escribe en un archivo aparte y luego se cambia: si se apaga a mitad, no se pierde lo guardado
let guardando = false;
async function guardar() {
  if (guardando) return; guardando = true;
  try { await fs.mkdir(DIR, { recursive: true }); await fs.writeFile(FILE + '.tmp', JSON.stringify(E)); await fs.rename(FILE + '.tmp', FILE); } catch {}
  guardando = false;
}

// Lo que valía cada moneda comprada: cuando hay muchos apuntes, se dejan unos 300 repartidos por todo el rato (antes se borraba el principio)
const apretar = (h) => (h.length > 600 ? repartir(h, 300) : h);
const repartir = (h, n) => { const paso = (h.at(-1)[0] - h[0][0]) / n; let sig = -Infinity; return h.filter(([t], i) => { if (i < h.length - 1 && t < sig) return false; sig = t + paso; return true; }); }; // unos n apuntes, repartidos en el tiempo
// El saldo se apunta cada 5 s. Para no perder el histórico, los puntos viejos se aclaran (uno por minuto a partir de 6 h,
// uno cada 5 min a partir de 3 días) en vez de borrarse
function aclarar(c) {
  const ahora = Date.now(); let ult = 0;
  return c.filter(([t], i) => { const v = ahora - t, paso = v > 72 * 3600e3 ? 300000 : v > 6 * 3600e3 ? 60000 : 0; if (i && i < c.length - 1 && t - ult < paso) return false; ult = t; return true; });
}
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const eur = (x) => (x < 0 ? '−' : '') + Math.abs(x).toFixed(2).replace('.', ',') + ' €';
const mas = (x) => (x >= 0 ? '+' : '') + eur(x);
const pc = (x, d = 0) => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(d).replace('.', ',') + ' %';
const miles = (x) => Math.round(x).toLocaleString('es-ES', { useGrouping: true });
const clamp = (x) => Math.max(0, Math.min(1, x));
const limpia = (s) => String(s || '?').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim().slice(0, 24);
const valor = () => E.cash + E.abiertas.reduce((a, p) => a + p.valor, 0);
function decir(agente, texto, tipo = '') {
  E.mensajes.unshift({ n: ++E.nmsg, t: Date.now(), agente, texto, tipo });
  if (E.mensajes.length > 400) E.mensajes.length = 400;
}

// ---------- Fuentes de datos ----------
async function json(url, opts = {}) {
  try { const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(12000) }); return { status: r.status, j: r.ok ? await r.json() : null }; } catch { return { status: 0, j: null }; }
}
// GeckoTerminal deja unas 30 consultas por minuto (compartidas con la rueda). Si dice «espera», se deja para la siguiente vuelta
let gtLibre = 0;
async function gt(url, urgente) {
  if (!urgente && Date.now() < gtLibre) return null;
  const { status, j } = await json(url, { headers: { Accept: 'application/json' } });
  if (status === 429) gtLibre = Date.now() + 15000;
  return j;
}
let solT = 0;
async function precioSol() { // euros por SOL
  if (Date.now() - solT < MIN && E.solEur) return E.solEur;
  const { j } = await json('https://api.binance.com/api/v3/ticker/price?symbol=SOLEUR');
  if (+j?.price > 0) { E.solEur = +j.price; solT = Date.now(); }
  return E.solEur;
}
// Jupiter: cuánto se recibe de verdad cambiando 'amount'. sinRuta = no hay a quién vendérsela
async function cotiza(desde, hacia, amount) {
  const { status, j } = await json(`${JUP}/swap/v1/quote?inputMint=${desde}&outputMint=${hacia}&amount=${BigInt(Math.floor(amount))}&slippageBps=1500`);
  if (status === 400) return { sinRuta: true };
  return j?.outAmount ? { out: Number(j.outAmount) } : null;
}
async function saldo(owner, mint) { // monedas que tiene una cartera
  const { j } = await json(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { mint }, { encoding: 'jsonParsed' }] }) });
  return j?.result ? j.result.value.reduce((a, v) => a + Number(v.account.data.parsed.info.tokenAmount.amount), 0) : null;
}
async function mercados(pools) { // datos de muchos mercados a la vez (30 por consulta)
  const out = [];
  for (let k = 0; k < pools.length; k += 300) {
    const lotes = []; for (let i = k; i < Math.min(k + 300, pools.length); i += 30) lotes.push(pools.slice(i, i + 30));
    for (const { j } of await Promise.all(lotes.map((l) => json(`${DS}/latest/dex/pairs/solana/${l.join(',')}`)))) out.push(...(j?.pairs || []));
  }
  return out;
}
// Sus últimas ~300 operaciones: cuánta gente distinta hay, y cuánto son una compra y una venta casi iguales en menos de 5 s (volumen falso)
async function operaciones(pool) {
  const j = await gt(`${GT}/pools/${pool}/trades`, true); if (!j?.data) return null;
  const T = j.data.map(({ attributes: a }) => ({ t: Date.parse(a.block_timestamp), k: a.kind, v: +a.volume_in_usd, w: a.tx_from_address })).filter((x) => x.v > 1).sort((a, b) => a.t - b.t);
  if (T.length < 50) return { pocas: true };
  const usado = new Set(); let tot = 0, par = 0, mismo = 0;
  for (const x of T) tot += x.v;
  for (let i = 0; i < T.length; i++) {
    if (usado.has(i)) continue;
    for (let k = i + 1; k < T.length && T[k].t - T[i].t <= 5000; k++) {
      if (usado.has(k) || T[k].k === T[i].k || Math.abs(T[k].v - T[i].v) > 0.02 * Math.max(T[i].v, T[k].v)) continue;
      usado.add(i); usado.add(k); par += T[i].v + T[k].v; if (T[i].w === T[k].w) mismo += T[i].v + T[k].v; break;
    }
  }
  return { pares: par / tot, mismo: mismo / tot, gente: new Set(T.map((x) => x.w)).size };
}

// ---------- 1 · RADAR (cada minuto) ----------
// Si la rueda está encendida, aprovecha la lista de monedas que ya vigila: así no se le piden dos veces a GeckoTerminal
async function deLaRueda() {
  try {
    const f = path.join(ROOT, 'data', 'rueda', 'estado.json'); if (Date.now() - (await fs.stat(f)).mtimeMs > 2 * MIN) return null;
    return Object.entries(JSON.parse(await fs.readFile(f, 'utf8')).watch || {});
  } catch { return null; }
}
// Monedas que acaban de poner su ficha en DexScreener (logo, web…): otra forma de encontrar las que empiezan a moverse
async function conFicha() {
  const { j } = await json(`${DS}/token-profiles/latest/v1`); if (!Array.isArray(j)) return [];
  const T = [...new Set(j.filter((x) => x.chainId === 'solana' && x.tokenAddress?.endsWith('pump')).map((x) => x.tokenAddress))].filter((t) => !Object.values(E.watch).some((w) => w.token === t)).slice(0, 30);
  return T.length ? (await json(`${DS}/tokens/v1/solana/${T.join(',')}`)).j || [] : [];
}
let turno = 0, tendT = 0;
async function buscar() {
  const rueda = await deLaRueda(), tend = [`${GT}/trending_pools?duration=5m`, `${GT}/trending_pools?duration=1h`, `${GT}/trending_pools?duration=1h&page=2`][turno % 3];
  const [jn, jt, fichas] = await Promise.all([rueda ? null : gt(`${GT}/new_pools?page=1`), Date.now() - tendT > (rueda ? 3 : 1) * MIN - 5000 ? gt(tend) : null, conFicha()]);
  if (jt) { turno++; tendT = Date.now(); } // si GeckoTerminal está saturado, repite la misma lista la próxima vez
  const ahora = Date.now(); let nuevas = 0, calientes = 0;
  for (const [pool, w] of rueda || []) {
    if (!w.token?.endsWith('pump') || E.watch[pool] || ahora > Math.max(w.creada + REGLAS.nuevaMax * MIN, w.hasta || 0)) continue;
    E.watch[pool] = { token: w.token, creada: w.creada, hasta: w.hasta || 0 }; nuevas++; E.cuenta.vistas++;
  }
  for (const x of fichas) if (x.pairAddress && !E.watch[x.pairAddress]) { E.watch[x.pairAddress] = { token: x.baseToken.address, creada: x.pairCreatedAt || ahora, hasta: ahora + REGLAS.tendDura * MIN }; nuevas++; E.cuenta.vistas++; }
  for (const [j, esTend] of [[jn, false], [jt, true]]) for (const x of j?.data || []) {
    const a = x.attributes, token = x.relationships.base_token.data.id.replace(/^solana_/, ''), creada = Date.parse(a.pool_created_at);
    if (!token.endsWith('pump') && x.relationships.dex.data.id !== 'pump-fun') continue; // solo las nacidas en pump.fun
    const w = E.watch[a.address];
    if (esTend) { if (!(w?.hasta > ahora)) calientes++; } else if (!w) nuevas++;
    if (!w) E.cuenta.vistas++;
    E.watch[a.address] = { ...w, token, creada, hasta: esTend ? ahora + REGLAS.tendDura * MIN : w?.hasta || 0 };
  }
  for (const [k, w] of Object.entries(E.watch)) if (ahora > Math.max(w.creada + REGLAS.nuevaMax * MIN, w.hasta)) delete E.watch[k];
  const M = await mercados(Object.keys(E.watch));
  if (!M.length) { if (Object.keys(E.watch).length) decir('radar', 'DexScreener no responde. Lo intento en un minuto.', 'mal'); return; }
  let entran = 0;
  for (const x of M) {
    const w = E.watch[x.pairAddress], p = +x.priceUsd; if (!w || !(p > 0)) continue;
    const vol = +x.volume?.h1 || 0, liq = x.liquidity?.usd, mcap = +x.marketCap || +x.fdv || 0, r = E.radar[x.pairAddress];
    const vale = vol >= REGLAS.volMin && (liq >= REGLAS.liqMin || (liq == null && x.dexId === 'pumpfun')) && mcap <= REGLAS.mcapMax && !E.negra[w.token];
    if (!vale) { if (r && (vol < REGLAS.volMin * 0.75 || E.negra[w.token])) delete E.radar[x.pairAddress]; continue; }
    if (r || Object.values(E.radar).some((y) => y.id === w.token)) continue;
    // Empieza su gráfico con el precio de hace 5 min (si ya existía)
    const antes = p / (1 + (+x.priceChange?.m5 || 0) / 100), hist = ahora - w.creada > 6 * MIN ? [[ahora - 5 * MIN, antes]] : [];
    E.radar[x.pairAddress] = { id: w.token, pool: x.pairAddress, nombre: limpia(x.baseToken?.symbol), img: x.info?.imageUrl || null, creada: w.creada, desde: ahora, hist };
    entran++; poner(E.radar[x.pairAddress], x);
  }
  for (const [k] of Object.entries(E.radar)) if (!E.watch[k]) delete E.radar[k];
  // Como mucho 40 a la vez: las que más mueven
  for (const r of Object.values(E.radar).sort((a, b) => b.vol - a.vol).slice(40)) delete E.radar[r.pool];
  E.busca = { t: ahora, vigiladas: Object.keys(E.watch).length, nuevas, calientes };
  if (entran || !(E.avisoRadar > ahora - 5 * MIN)) { E.avisoRadar = ahora; decir('radar', `Miro ${miles(Object.keys(E.watch).length)} monedas de pump.fun. ${entran === 1 ? 'Entra 1 nueva' : entran ? `Entran ${entran} nuevas` : 'Ninguna nueva'} en la ola; ahora hay ${Object.keys(E.radar).length}.`); }
}

// ---------- 2 · OLA (cada 15 s): en qué momento está cada moneda ----------
function poner(r, x) {
  const p = +x.priceUsd, u = r.hist.at(-1)?.[1]; if (!(p > 0) || (u && p > u * 5)) return; // un salto así en 15 s no es creíble
  r.precio = p; r.vol = +x.volume?.h1 || 0; r.liq = x.liquidity?.usd ?? null; r.mcap = +x.marketCap || +x.fdv || 0; r.cambio = +x.priceChange?.h1 || 0;
  r.compran = +x.txns?.h1?.buys || 0; r.venden = +x.txns?.h1?.sells || 0; r.c5 = +x.txns?.m5?.buys || 0; r.v5 = +x.txns?.m5?.sells || 0;
  r.hist.push([Date.now(), p]);
  while (r.hist.length > 2 && r.hist[0][0] < Date.now() - REGLAS.ventana * MIN) r.hist.shift();
  fase(r);
}
const esJoven = (r) => Date.now() - r.creada < REGLAS.joven * MIN;
// mirando → arriba → cayendo → rebota (¡ahora!). Si cae demasiado, hundida
function fase(r) {
  const h = r.hist, n = h.length; let iA = 0, iB;
  for (let i = 1; i < n; i++) if (h[i][1] >= h[iA][1]) iA = i;
  iB = iA; for (let i = iA; i < n; i++) if (h[i][1] <= h[iB][1]) iB = i;
  const alto = h[iA][1], bajo = h[iB][1], p = h[n - 1][1];
  r.caida = 1 - p / alto; r.fondo = 1 - bajo / alto; r.rebote = p / bajo - 1;
  const obs = Date.now() - r.desde, pide = Math.max(REGLAS.rebote, REGLAS.recupera * (alto / bajo - 1));
  r.pide = pide; r.baja = esJoven(r) ? REGLAS.bajaJoven : REGLAS.baja;
  r.fase = obs < 2 * MIN ? 'mirando' : r.fondo > REGLAS.hunde ? 'hundida' : r.fondo < r.baja ? 'arriba'
    : r.rebote >= pide && Date.now() - h[iB][0] >= 30000 && r.c5 >= r.v5 * 0.9 ? 'rebota' : 'cayendo';
}
async function seguir() {
  const pools = Object.keys(E.radar); if (!pools.length) return;
  for (const x of await mercados(pools)) if (E.radar[x.pairAddress]) poner(E.radar[x.pairAddress], x);
  if (E.pausado) return;
  const ahora = Date.now();
  const listas = Object.values(E.radar).filter((r) => r.fase === 'rebota' && !(E.espera[r.id] > ahora) && !E.negra[r.id] && !E.abiertas.some((p) => p.id === r.id)).sort((a, b) => b.vol - a.vol);
  for (const r of listas.slice(0, 2)) {
    const inv = Math.min(E.cash, valor() * REGLAS.parte);
    if (E.abiertas.length >= REGLAS.maxAbiertas || inv < 2) { if (!(E.avisoLleno > ahora - 10 * MIN)) { E.avisoLleno = ahora; decir('cartera', `${r.nombre} está rebotando, pero ya tengo ${E.abiertas.length} monedas. Espero a vender alguna.`); } return; }
    // En la última hora ya ha subido demasiado: en la rueda, las que más habían subido eran las que perdían.
    // Con menos de 2 h no se mira: cuenta desde que nació y sale enorme siempre (a esas se les pide una caída mayor)
    if (!esJoven(r) && r.cambio / 100 >= REGLAS.subidaMax) { vetar(r, `ya ha subido ${pc(r.cambio / 100)} en 1 h: llego tarde`, 'ola'); continue; }
    const R = await escudo(r, inv);
    if (R?.decision === 'compra') await comprar(r, R, inv);
  }
}
function vetar(r, porque, agente = 'escudo') {
  E.espera[r.id] = Date.now() + REGLAS.veta * MIN; if (E.radar[r.pool]) E.radar[r.pool].veto = porque;
  decir(agente, `${r.nombre}: no la compro, ${porque}.`, 'mal');
}

// ---------- 3 · ESCUDO: ocho pruebas; si falla una, no se compra ----------
// Copias: si otra moneda que se llama igual tiene 3 veces más dinero dentro (y se mueve de verdad), esta es la imitación
const simbolo = (s) => String(s || '').trim().replace(/^\$/, '').toLowerCase();
async function copia(r) {
  const { j } = await json(`${DS}/latest/dex/search?q=${encodeURIComponent(r.nombre)}`); if (!j?.pairs) return null;
  const por = {};
  for (const p of j.pairs) {
    if (p.chainId !== 'solana' || simbolo(p.baseToken?.symbol) !== simbolo(r.nombre)) continue;
    const t = (por[p.baseToken.address] ||= { liq: 0, vol: 0 }); t.liq += +p.liquidity?.usd || 0; t.vol += +p.volume?.h24 || 0;
  }
  const mia = Math.max(r.liq || 0, por[r.id]?.liq || 0);
  return Object.entries(por).filter(([k, t]) => k !== r.id && t.liq >= mia * 3 && t.liq >= REGLAS.liqMin && t.vol >= t.liq * 0.1).sort((a, b) => b[1].liq - a[1].liq)[0]?.[1] || null;
}
async function escudo(r, inv) {
  // Primero sus operaciones, que es lo que más falla: si GeckoTerminal está saturado, se reintenta cada 15 s (hasta 3 min)
  const ops = await operaciones(r.pool);
  if (!ops) {
    if ((E.intentos[r.id] = (E.intentos[r.id] || 0) + 1) <= 12) return null;
    delete E.intentos[r.id]; vetar(r, 'GeckoTerminal está saturado y no puedo revisarla'); return null;
  }
  const R = E.escudo = { t: Date.now(), id: r.id, pool: r.pool, nombre: r.nombre, img: r.img, pruebas: {}, nota: null, decision: null };
  const sol = await precioSol();
  const [{ j: rc }, ida, cp] = await Promise.all([json(`https://api.rugcheck.xyz/v1/tokens/${r.id}/report`), sol ? cotiza(SOL, r.id, (inv / sol) * 1e9) : null, copia(r)]);
  // Si falta algún dato se reintenta en la siguiente vuelta; si sigue faltando, no se compra
  if (!rc?.token || !ida) {
    if ((E.intentos[r.id] = (E.intentos[r.id] || 0) + 1) <= 12) { E.escudo = null; return null; }
    delete E.intentos[r.id]; R.decision = 'veto'; R.pruebas = { [!rc?.token ? 'mint' : 'venta']: { ok: false, nota: 0, txt: 'No he conseguido los datos para revisarla' } };
    vetar(r, 'no he conseguido los datos para revisarla'); return R;
  }
  delete E.intentos[r.id];
  const vuelta = ida.out ? await cotiza(r.id, SOL, ida.out) : null;
  const poner = async (k, ok, nota, txt) => { await dormir(260); R.pruebas[k] = { ok, nota: +clamp(nota).toFixed(2), txt }; };

  await poner('original', !cp, cp ? 0 : 1, cp ? `es una copia: hay otra igual con ${miles(cp.liq)} $ dentro` : 'no hay otra más grande con su nombre');
  const supply = Number(rc.token.supply) || 1, known = rc.knownAccounts || {}, grandes = (rc.topHolders || []).filter((h) => !['AMM', 'LOCKER'].includes(known[h.owner]?.type) && !['AMM', 'LOCKER'].includes(known[h.address]?.type));
  await poner('mint', !rc.mintAuthority && !rc.freezeAuthority, rc.mintAuthority || rc.freezeAuthority ? 0 : 1, rc.mintAuthority ? 'el creador puede fabricar más monedas' : rc.freezeAuthority ? 'el creador puede congelar las de los demás' : 'nadie puede fabricar ni congelar monedas');
  const mk = [...(rc.markets || [])].sort((a, b) => (b.lp?.quoteUSD + b.lp?.baseUSD || 0) - (a.lp?.quoteUSD + a.lp?.baseUSD || 0))[0], lock = mk ? +mk.lp?.lpLockedPct || 0 : 100;
  await poner('lp', lock >= 90, lock / 100, !mk ? 'aún está en pump.fun: nadie puede sacar el dinero' : lock >= 90 ? `${Math.round(lock)} % del dinero bloqueado` : `solo el ${Math.round(lock)} % está bloqueado: pueden llevarse el dinero`);
  const dev = (Number(rc.creatorBalance) || 0) / supply, mal = (rc.risks || []).find((x) => /creator|rugged/i.test(x.name) && x.level === 'danger');
  await poner('dev', dev <= 0.1 && !mal, 1 - dev * 5, mal ? 'su creador tiene un historial peligroso' : `el creador guarda el ${(dev * 100).toFixed(dev < 0.1 ? 1 : 0).replace('.', ',')} %`);
  const top1 = grandes[0]?.pct || 0, top10 = grandes.slice(0, 10).reduce((a, h) => a + h.pct, 0);
  await poner('holders', top1 <= 20 && top10 <= 50, 1 - Math.max(0, top10 - 15) / 35, top1 > 20 ? `una sola cartera tiene el ${Math.round(top1)} %` : `diez carteras tienen el ${Math.round(top10)} %`);
  const ins = (rc.topHolders || []).filter((h) => h.insider).reduce((a, h) => a + h.pct, 0), red = +rc.graphInsidersDetected || 0;
  await poner('insiders', ins <= 20, 1 - ins / 25 - Math.min(red, 50) / 250, ins > 0 ? `carteras conectadas entre sí tienen el ${Math.round(ins)} %` : 'no hay carteras conectadas entre las grandes');
  const vend = r.compran ? r.venden / r.compran : 1;
  const falso = ops.pocas ? 'casi no tiene operaciones' : ops.mismo >= 0.5 ? `el ${Math.round(ops.mismo * 100)} % son carteras comprándose a sí mismas` : ops.pares >= 0.8 ? `el ${Math.round(ops.pares * 100)} % son compras y ventas gemelas`
    : r.compran >= 50 && vend < 0.1 ? `${miles(r.compran)} compras y solo ${miles(r.venden)} ventas en 1 h` : ops.gente < REGLAS.genteMin ? `solo la mueven ${ops.gente} carteras` : '';
  await poner('volumen', !falso, falso ? 0 : 1 - ops.pares * 0.6 - ops.mismo * 0.4, falso || `${ops.gente} carteras distintas en sus últimas operaciones`);
  const back = vuelta?.out ? (vuelta.out / 1e9) * sol - 2 * REGLAS.gas : 0, pierde = 1 - back / inv;
  await poner('venta', !!vuelta?.out && pierde <= REGLAS.idaVuelta, 1 - pierde / 0.25, ida.sinRuta || vuelta?.sinRuta ? 'no hay a quién vendérsela' : !vuelta ? 'Jupiter no responde' : `comprar y vender ya mismo pierde el ${(pierde * 100).toFixed(1).replace('.', ',')} %`);

  const K = Object.keys(PRUEBAS), malas = K.filter((k) => !R.pruebas[k].ok);
  R.nota = +(K.reduce((a, k) => a + R.pruebas[k].nota, 0) / K.length).toFixed(2);
  R.decision = malas.length ? 'veto' : R.nota >= REGLAS.nota ? 'compra' : 'floja';
  E.cuenta.revisadas++; for (const k of malas) E.vetos[k] = (E.vetos[k] || 0) + 1;
  if (R.decision !== 'compra') { E.cuenta.vetadas++; vetar(r, malas.length ? R.pruebas[malas[0]].txt + (malas.length > 1 ? ` (y falla ${malas.length - 1} más)` : '') : `pasa justa (${Math.round(R.nota * 100)} de 100)`); }
  E.revisadas.unshift({ t: R.t, id: r.id, pool: r.pool, nombre: r.nombre, img: r.img, nota: R.nota, decision: R.decision, malas, porque: malas.length ? R.pruebas[malas[0]].txt : '' }); if (E.revisadas.length > 40) E.revisadas.length = 40;
  Object.assign(R, { qty: ida.out, back }); privado.set(R, { creador: rc.creator || null, ballena: grandes[0]?.owner && grandes[0].owner !== rc.creator ? grandes[0].owner : null });
  return R;
}
const privado = new WeakMap();

// ---------- 4 · CARTERA ----------
async function comprar(r, R, inv) {
  const { creador, ballena } = privado.get(R);
  const [cIni, bIni] = await Promise.all([creador ? saldo(creador, r.id) : null, ballena ? saldo(ballena, r.id) : null]);
  E.cash -= inv;
  E.abiertas.push({
    id: r.id, pool: r.pool, nombre: r.nombre, img: r.img, invertido: inv, qty: R.qty, valor: R.back, pico: R.back, real: R.back, px: r.precio, realT: Date.now(), t: Date.now(),
    hist: [[Date.now(), R.back]], nota: R.nota, mcap: r.mcap, creador, cIni, ballena, bIni, sinRuta: 0, mudo: 0, parada: 0,
  });
  decir('cartera', `Compro ${eur(inv)} de ${r.nombre}. Había caído un ${Math.round(r.fondo * 100)} % y ya rebota un ${Math.round(r.rebote * 100)} %. Escudo: ${Math.round(R.nota * 100)} de 100.`, 'compra');
}
function vender(p, recibido, motivo, negra) {
  recibido = Math.max(0, recibido); E.cash += recibido;
  const res = recibido - p.invertido;
  E.cerradas.unshift({ id: p.id, pool: p.pool, nombre: p.nombre, img: p.img, invertido: p.invertido, recibido, resultado: res, pico: p.pico, abierta: p.t, cerrada: Date.now(), motivo, hist: repartir(p.hist, 60) });
  if (E.cerradas.length > 2000) E.cerradas.length = 2000;
  E.abiertas = E.abiertas.filter((x) => x !== p);
  if (negra) E.negra[p.id] = Date.now(); else E.espera[p.id] = Date.now() + REGLAS.descansa * MIN;
  decir('cartera', `Vendo ${p.nombre}: ${motivo}. ${mas(res)} (${pc(res / p.invertido, 1)}).`, res >= 0 ? 'bien' : 'mal');
}
// Por qué habría que vender ahora mismo (o null)
function salida(p) {
  const activa = p.pico >= p.invertido * (1 + REGLAS.activa);
  if (!activa && p.valor <= p.invertido * (1 - REGLAS.stop)) return 'ha caído un 12 %';
  if (activa && p.valor <= p.pico * (1 - REGLAS.cola)) return `ha caído un 10 % desde lo más alto (${pc(p.pico / p.invertido - 1)})`;
  return null;
}
const sigue = (p) => E.abiertas.includes(p);
let mirarVol = 0;
async function vigilar() {
  if (E.abiertas.length) {
    // Cada 5 s, el precio de mercado de todas a la vez; cada 15 s (y siempre antes de vender), lo que daría Jupiter de verdad
    const M = Object.fromEntries((await mercados(E.abiertas.map((p) => p.pool))).map((x) => [x.pairAddress, +x.priceUsd]));
    await Promise.all(E.abiertas.map((p) => vigila1(p, M[p.pool])));
    if (Date.now() - mirarVol > MIN) { mirarVol = Date.now(); await paradas(); }
  }
  for (const [k, t] of Object.entries(E.espera)) if (t < Date.now()) { delete E.espera[k]; for (const r of Object.values(E.radar)) if (r.id === k) delete r.veto; }
  E.curva.push([Date.now(), +valor().toFixed(3)]); if (E.curva.length > 20000) E.curva = aclarar(E.curva);
}
async function vigila1(p, px) {
  if (px > 0 && px < p.px * 5) p.valor = p.real * (px / p.px);
  const toca = Date.now() - p.realT >= 15000;
  if (toca || salida(p)) {
    const sol = await precioSol(), q = sol ? await cotiza(p.id, SOL, p.qty) : null;
    if (q?.sinRuta) { if (++p.sinRuta >= 2) vender(p, 0, 'ya no hay a quién vendérsela, se han llevado el dinero', true); return; }
    if (q) {
      const v = (q.out / 1e9) * sol - REGLAS.gas;
      if (v < p.real * 5) { p.real = p.valor = v; if (px > 0) p.px = px; p.realT = Date.now(); p.sinRuta = p.mudo = 0; }
    } else if (++p.mudo < 4) { if (salida(p)) return; } // sin respuesta de Jupiter no vende a ciegas; a la cuarta, con el precio de mercado
    if (toca && sigue(p)) for (const [quien, w, ini] of [['el creador', p.creador, p.cIni], ['la mayor cartera', p.ballena, p.bIni]]) {
      if (!sigue(p) || !w || !(ini > 0)) continue;
      const s = await saldo(w, p.id);
      if (s != null && s < ini * (1 - REGLAS.devVende)) vender(p, p.valor, `${quien} ha empezado a vender`, true);
    }
  }
  if (!sigue(p)) return;
  p.hist.push([Date.now(), +p.valor.toFixed(4)]); p.hist = apretar(p.hist);
  const m = salida(p); if (m) return vender(p, p.valor, m);
  if (p.valor > p.pico) { if (p.pico < p.invertido * (1 + REGLAS.activa) && p.valor >= p.invertido * (1 + REGLAS.activa)) decir('cartera', `${p.nombre} ya va ${pc(p.valor / p.invertido - 1)}: la dejo correr.`, 'bien'); p.pico = p.valor; }
}
// Paradas: si en la última hora mueve menos de 10.000 $ (dos veces seguidas), se vende. La primera hora no se mira, y sin datos no se vende
async function paradas() {
  for (const p of [...E.abiertas]) {
    if (Date.now() - p.t < 60 * MIN) continue;
    const { j } = await json(`${DS}/token-pairs/v1/solana/${p.id}`);
    if (!Array.isArray(j) || !j.some((x) => x.pairAddress === p.pool) || !sigue(p)) continue;
    const v = j.reduce((t, x) => t + (+x.volume?.h1 || 0), 0);
    if (v >= REGLAS.paradaVol) p.parada = 0; else if (++p.parada >= 2) vender(p, p.valor, `está parada, solo ha movido ${miles(v)} $ en 1 h`);
  }
}

// ---------- Bucles ----------
const prox = { radar: 0, ola: 0, cartera: 0 };
async function bucle(nombre, cada, fn) {
  while (true) {
    const t = Date.now();
    try { await fn(); } catch (e) { decir(nombre, 'Error: ' + e.message, 'mal'); }
    if (nombre === 'cartera') await guardar();
    prox[nombre] = Math.max(Date.now() + 1000, t + cada); await dormir(prox[nombre] - Date.now());
  }
}
if (!E.mensajes.length) decir('cartera', `Empiezo con ${eur(REGLAS.capital)} ficticios. Nada de dinero real.`);
bucle('radar', MIN, buscar); bucle('ola', 15000, seguir); bucle('cartera', 5000, vigilar);

// ---------- Web ----------
// Reduce una curva a unos 'n' puntos, guardando el mínimo y el máximo de cada tramo
function resume(c, n) {
  if (c.length <= n) return c;
  const out = [c[0]], k = c.length / (n / 2);
  for (let i = 0; i < n / 2; i++) { const s = c.slice(Math.floor(i * k), Math.floor((i + 1) * k)); if (!s.length) continue; let a = s[0], b = s[0]; for (const x of s) { if (x[1] < a[1]) a = x; if (x[1] > b[1]) b = x; } out.push(...(a === b ? [a] : a[0] < b[0] ? [a, b] : [b, a])); }
  out.push(c.at(-1)); return out;
}
const RANGOS = { '1h': 60 * MIN, '6h': 360 * MIN, '24h': 1440 * MIN };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/estado') {
    const ahora = Date.now(), n = +u.searchParams.get('n') || 0, rango = RANGOS[u.searchParams.get('rango')], desde = rango ? ahora - rango : 0, c = E.cerradas;
    const quita = ({ hist, creador, ballena, cIni, bIni, qty, ...p }) => ({ ...p, hist: resume(hist, 80).map(([t, v]) => [t, v]) });
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
      ahora, inicio: E.inicio, pausado: E.pausado, valor: valor(), cash: E.cash, reglas: REGLAS, nombres: PRUEBAS, cuenta: E.cuenta, vetos: E.vetos, busca: E.busca || null, prox,
      curva: resume(E.curva.filter(([t]) => t >= desde), 500), abiertas: E.abiertas.map(quita), escudo: E.escudo, revisadas: E.revisadas,
      radar: Object.values(E.radar).map((r) => ({ ...quita(r), vetada: E.espera[r.id] > ahora ? r.veto || 'acabo de venderla' : null, mia: E.abiertas.some((p) => p.id === r.id) })),
      cerradas: c.slice(0, 60).map((x) => ({ ...x, hist: resume(x.hist, 40) })),
      total: { ganan: c.filter((x) => x.resultado > 0).length, pierden: c.filter((x) => x.resultado <= 0).length, ganado: c.reduce((a, x) => a + Math.max(0, x.resultado), 0), perdido: c.reduce((a, x) => a + Math.min(0, x.resultado), 0) },
      nmsg: E.nmsg, mensajes: E.mensajes.filter((m) => m.n > n).slice(0, 120),
    }));
  }
  if (req.method === 'POST') {
    // Solo la propia web puede pausar o reiniciar (no otra página abierta en el navegador)
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return res.writeHead(403).end();
    if (u.pathname === '/pausa') { E.pausado = !E.pausado; decir('cartera', E.pausado ? 'En pausa: no compro nada nuevo, pero sigo vigilando lo que tengo.' : 'En marcha otra vez.'); await guardar(); return res.writeHead(204).end(); }
    if (u.pathname === '/reiniciar') { E = { ...nuevo(), nmsg: E.nmsg, watch: E.watch, radar: E.radar, solEur: E.solEur }; decir('cartera', `Empiezo de nuevo con ${eur(REGLAS.capital)} ficticios.`); await guardar(); return res.writeHead(204).end(); }
  }
  if (u.pathname === '/' || u.pathname === '/index.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await fs.readFile(path.join(ROOT, 'src', 'pump.html')));
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`Bot Pump (100 € ficticios): http://localhost:${PORT}`));
