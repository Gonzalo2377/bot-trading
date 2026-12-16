// LA RUEDA DE 10 AGENTES: un bot de memecoins de Solana en local y con DINERO FICTICIO, inspirado en un tuit
// («10 agentes en una rueda, cada uno con un trabajo; 8 pueden vetar una moneda ellos solos»).
// Solo lee datos públicos y gratis; no hay cartera, ni claves, ni órdenes:
//   GeckoTerminal  monedas nuevas y últimas operaciones
//   DexScreener    volumen, dinero dentro y compras y ventas de cada moneda
//   RugCheck       quién la creó, quién tiene las monedas y si pueden sacar el dinero
//   Jupiter        el precio real al que se compraría y se vendería (si no hay a quién venderla, lo dice)
//   Solana         cuántas monedas le quedan al creador y a la mayor cartera, para vender si empiezan a vender
// Los agentes:
//   SCOUT      cada 30 s mira las monedas nuevas de Solana (sus 3 primeras horas) y, cada 3 min, las que están en tendencia en GeckoTerminal (también viejas que despiertan, si valen menos de 10 M $)
//              (de menos de 24 h); con datos de DexScreener pasa a la rueda las que mueven dinero de verdad
//   MINT       veta si el creador puede fabricar más monedas o congelar las de los demás
//   LIQUIDEZ   veta si el creador puede sacar el dinero del mercado (debe estar bloqueado o quemado)
//   CREADOR    veta si el creador guarda muchas monedas o tiene estafas anteriores; con la moneda comprada, vigila si vende
//   DUEÑOS     veta si unas pocas carteras tienen casi todo
//   INSIDERS   veta si carteras conectadas entre sí (francotiradores, amigos del creador) tienen mucho
//   VENTA      prueba de venta: pide a Jupiter comprar y vender al momento; veta si no se puede o se pierde mucho
//   VOLUMEN    veta si el volumen es falso (las mismas carteras comprándose a sí mismas) o casi nadie consigue vender
//   IMPULSO    veta si se está desplomando o si la subida es absurda
//   EJECUTOR   compra solo si nadie veta y el consenso es de 0,80 o más; una moneda cada vez; stop −12 %;
//              desde +15 % vende si cae un 10 % desde lo más alto; cada 5 s vende al momento si el creador o la mayor cartera venden
//   node src/rueda_bot.js      →  http://localhost:8791
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './candles.js';

const GT = 'https://api.geckoterminal.com/api/v2/networks/solana', JUP = 'https://lite-api.jup.ag', RPC = 'https://api.mainnet-beta.solana.com';
const SOL = 'So11111111111111111111111111111111111111112';
const DIR = process.env.RUEDA_DIR || path.join(ROOT, 'data', 'rueda'), FILE = path.join(DIR, 'estado.json');
const PORT = Number(process.env.PORT) || 8791;
const REGLAS = {
  capital: 200, parte: 0.25, maxAbiertas: 3, volMin: 40000, liqMin: 10000, consenso: 0.8, stop: 0.12, activa: 0.15, cola: 0.1, gas: 0.01,
  idaVuelta: 0.06, devVende: 0.05, espera: 5, vigila: 180, tendencia: 3, porVuelta: 5, vuelta: 30, mira: 5, descanso: 10, subidaMax: 2.5, tendMcap: 10e6,
};
const AGENTES = {
  scout: ['Scout', 'Mira las monedas nuevas de Solana', false],
  mint: ['Mint', 'Nadie puede fabricar ni congelar monedas', true],
  lp: ['Liquidez', 'El dinero del mercado está bloqueado', true],
  dev: ['Creador', 'No guarda muchas ni tiene estafas; si vende, salimos', true],
  holders: ['Dueños', 'Pocas carteras no tienen casi todo', true],
  insiders: ['Insiders', 'Carteras conectadas no tienen mucho', true],
  venta: ['Prueba de venta', 'Se puede vender sin perder mucho', true],
  volumen: ['Volumen', 'El volumen es real y la gente vende', true],
  impulso: ['Impulso', 'Ni se desploma ni ha subido ya más de un 250 % en 1 h', true],
  executor: ['Ejecutor', `Compra con consenso ≥ ${REGLAS.consenso.toFixed(2)}, hasta ${REGLAS.maxAbiertas} a la vez; stop −12 %`, false],
};
const VETAN = Object.keys(AGENTES).filter((k) => AGENTES[k][2]);

const nuevo = () => ({
  inicio: Date.now(), cash: REGLAS.capital, abiertas: [], cerradas: [], curva: [[Date.now(), REGLAS.capital]], mensajes: [],
  vistos: {}, rechazos: {}, reintentos: {}, evaluadas: [], cuenta: { revisadas: 0, vetadas: 0, compradas: 0 }, espera: {}, negra: {}, watch: {}, pausado: false, rueda: null, costes: 0,
  agentes: Object.fromEntries(Object.keys(AGENTES).map((k) => [k, { t: 0, txt: 'Esperando…' }])),
});
let E;
try { E = JSON.parse(await fs.readFile(FILE, 'utf8')); } catch { E = nuevo(); }
E.nmsg ||= 0; E.prox = { scan: 0, risk: 0 }; E.fase = ''; E.reintentos ||= {}; E.cuenta ||= { revisadas: E.evaluadas.length, vetadas: E.evaluadas.filter((x) => x.decision !== 'compra').length, compradas: E.cerradas.length + (E.abierta ? 1 : 0) };
// Antes solo había una moneda comprada (abierta); ahora puede haber varias (abiertas)
E.abiertas ||= E.abierta ? [E.abierta] : []; delete E.abierta;
const limpia = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
// Al arrancar sin nada que vigilar, aprovecha las monedas que ya vigila el bot del vídeo (si lo tienes): así no espera 45 min
if (!Object.keys(E.watch || {}).length) try {
  const g = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'grok', 'estado.json'), 'utf8'));
  E.watch = Object.fromEntries(Object.entries(g.watch || {}).map(([k, w]) => [k, { token: w.token, nombre: limpia(w.nombre), creada: w.creada }]));
} catch { E.watch ||= {}; }
// Lo que valía cada moneda comprada: cuando hay muchos apuntes, se dejan unos 300 repartidos por todo el rato (antes se borraba el principio)
const apretar = (h) => (h.length > 600 ? repartir(h, 300) : h);
const repartir = (h, n) => { const paso = (h.at(-1)[0] - h[0][0]) / n; let sig = -Infinity; return h.filter(([t], i) => { if (i < h.length - 1 && t < sig) return false; sig = t + paso; return true; }); }; // unos n apuntes, repartidos en el tiempo
// El saldo se apunta cada 5 s. Para no perder el histórico, los puntos viejos se aclaran (uno por minuto a partir de 6 h,
// uno cada 5 min a partir de 3 días) en vez de borrarse
function aclarar(c) {
  const ahora = Date.now(); let ult = 0;
  return c.filter(([t], i) => { const v = ahora - t, paso = v > 72 * 3600e3 ? 300000 : v > 6 * 3600e3 ? 60000 : 0; if (i && i < c.length - 1 && t - ult < paso) return false; ult = t; return true; });
}
// Hasta el 16/12 los puntos viejos se borraban. El trozo perdido se rehace con las operaciones cerradas (que están todas): el saldo tras cada venta
if (E.curva.length > 2 && E.curva[1][0] - E.curva[0][0] > 30 * 60000) {
  const [ini, fin] = [E.curva[0], E.curva[1]], hueco = []; let v = ini[1];
  for (const o of [...E.cerradas].sort((a, b) => a.cerrada - b.cerrada)) { if (o.cerrada <= ini[0] || o.cerrada >= fin[0]) continue; hueco.push([o.cerrada - 1000, +v.toFixed(4)]); v += o.resultado; hueco.push([o.cerrada, +v.toFixed(4)]); }
  E.curva.splice(1, 0, ...hueco);
}
const guardar = () => fs.mkdir(DIR, { recursive: true }).then(() => fs.writeFile(FILE, JSON.stringify(E)));

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const usd = (x) => (x >= 0 ? '' : '−') + Math.abs(x).toFixed(2) + ' $';
const pc = (x, d = 0) => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(d) + ' %';
const clamp = (x) => Math.max(0, Math.min(1, x));
function decir(agente, texto, tipo = '') {
  E.agentes[agente] = { t: Date.now(), txt: texto };
  E.mensajes.unshift({ n: ++E.nmsg, t: Date.now(), agente, texto, tipo });
  if (E.mensajes.length > 1500) E.mensajes.length = 1500;
}
const valor = () => E.cash + E.abiertas.reduce((a, p) => a + p.valor, 0);

// ---------- Fuentes de datos ----------
// GeckoTerminal deja unas 30 consultas por minuto (compartidas con el bot del vídeo). Si dice «espera», no se espera:
// se sigue con lo que ya hay y se vuelve a intentar en la siguiente vuelta
let gtLibre = 0;
async function gt(url) {
  if (Date.now() < gtLibre) return null;
  try {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (r.ok) return await r.json();
    if (r.status === 429) gtLibre = Date.now() + 15000;
  } catch {}
  return null;
}
async function json(url, opts = {}) {
  try { const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(15000) }); return { status: r.status, j: r.ok ? await r.json() : null }; } catch { return { status: 0, j: null }; }
}
let solUsd = 0, solT = 0;
async function precioSol() {
  if (Date.now() - solT < 60000 && solUsd) return solUsd;
  const { j } = await json(`${JUP}/price/v3?ids=${SOL}`); const p = +j?.[SOL]?.usdPrice;
  if (p > 0) { solUsd = p; solT = Date.now(); }
  return solUsd;
}
// Jupiter: cuánto se recibe de verdad cambiando 'amount' (en unidades mínimas). sinRuta = no hay a quién vendérsela
async function cotiza(desde, hacia, amount) {
  const { status, j } = await json(`${JUP}/swap/v1/quote?inputMint=${desde}&outputMint=${hacia}&amount=${BigInt(Math.floor(amount))}&slippageBps=1500`);
  if (status === 400) return { sinRuta: true };
  if (!j?.outAmount) return null;
  return { out: Number(j.outAmount), impacto: +j.priceImpactPct || 0 };
}
async function saldo(owner, mint) { // monedas que tiene una cartera (en unidades mínimas)
  const { j } = await json(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [owner, { mint }, { encoding: 'jsonParsed' }] }) });
  if (!j?.result) return null;
  return j.result.value.reduce((a, v) => a + Number(v.account.data.parsed.info.tokenAmount.amount), 0);
}
// Volumen falso: en sus últimas ~300 operaciones, cuánto son una compra y una venta de casi la misma cantidad en menos de 5 s
const opsCache = {};
async function autocompra(pool) {
  const ca = opsCache[pool]; if (ca && Date.now() - ca.t < 180000) return ca.r;
  const j = await gt(`${GT}/pools/${pool}/trades`); if (!j?.data) return null;
  const r = medirOps(j); opsCache[pool] = { t: Date.now(), r }; return r;
}
function medirOps(j) {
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

// ---------- COMPRAS FANTASMA: solo para medir, por detrás ----------
// Cuando la rueda veta una moneda con UN solo agente en contra y consenso ≥ 0,85, la apunta como si la hubiera comprado y la sigue
// con las mismas reglas de venta (stop −12 %, desde +15 % vende si cae un 10 % desde lo más alto), con su precio de venta real (Jupiter).
// No toca el dinero, ni las operaciones, ni los gráficos, ni los mensajes: va a su propio archivo, data/rueda/fantasma.json.
const FFILE = path.join(DIR, 'fantasma.json'), idaDe = new WeakMap();
let F; try { F = JSON.parse(await fs.readFile(FFILE, 'utf8')); } catch { F = { abiertas: [], cerradas: [] }; }
const guardarF = () => fs.mkdir(DIR, { recursive: true }).then(() => fs.writeFile(FFILE, JSON.stringify(F, null, 1))).catch(() => {});
function fantasma(c, R, inv) {
  if (F.abiertas.some((x) => x.id === c.id)) return;
  const k = R.vetos[0], ida = idaDe.get(R), base = { id: c.id, pool: c.pool, nombre: c.nombre, t: Date.now(), consenso: R.consenso, veta: k, porque: R.votos[k]?.txt, votos: Object.fromEntries(Object.entries(R.votos).map(([a, v]) => [a, v.nota])) };
  if (!ida?.out || ida.sinRuta) F.cerradas.unshift({ ...base, invertido: inv, recibido: null, motivo: 'Jupiter no podía comprarla' });
  else F.abiertas.push({ ...base, invertido: inv, qty: ida.out, valor: inv, pico: inv, sinRuta: 0, hist: [[Date.now(), inv]] });
  guardarF();
}
function cerrarF(p, recibido, motivo) {
  F.abiertas = F.abiertas.filter((x) => x !== p);
  F.cerradas.unshift({ ...p, recibido, resultado: recibido - p.invertido, pct: recibido / p.invertido - 1, cerrada: Date.now(), motivo, hist: repartir(p.hist, 60) });
}
async function vigilarF() {
  if (!F.abiertas.length) return;
  const sol = await precioSol(); if (!sol) return;
  for (const p of [...F.abiertas]) {
    const q = await cotiza(p.id, SOL, p.qty);
    if (q?.sinRuta) { if (++p.sinRuta >= 2) cerrarF(p, 0, 'Jupiter ya no encuentra a quién venderla'); continue; }
    if (!q) continue;
    p.sinRuta = 0;
    const v = (q.out / 1e9) * sol - REGLAS.gas;
    if (v > p.valor * 10) continue; // salto increíble: igual que la rueda, no me lo creo
    p.valor = v; p.hist.push([Date.now(), +v.toFixed(4)]); p.hist = apretar(p.hist);
    const activa = p.pico >= p.invertido * (1 + REGLAS.activa);
    if (!activa && v <= p.invertido * (1 - REGLAS.stop)) cerrarF(p, v, 'cae un 12 %');
    else if (activa && v <= p.pico * (1 - REGLAS.cola)) cerrarF(p, v, `cae un 10 % desde lo más alto (${pc(p.pico / p.invertido - 1)})`);
    else if (v > p.pico) p.pico = v;
  }
  await guardarF();
}

// ---------- La rueda: cada agente vota con una nota de 0 a 1 y puede vetar ----------
async function evaluar(c, inv) {
  const R = E.rueda = { id: c.id, pool: c.pool, nombre: c.nombre, t: Date.now(), fase: 'impulso', votos: {}, consenso: null, decision: null };
  const votar = (k, ok, nota, txt) => { R.votos[k] = { ok, nota: +clamp(nota).toFixed(2), txt }; };
  const paso = async (k) => { R.fase = k; await espera(150); };
  // Todos los datos a la vez: operaciones (GeckoTerminal), informe (RugCheck) y prueba de venta (Jupiter); luego vota cada agente
  const sol = await precioSol();
  const [ac, { j: rc }, ida] = await Promise.all([autocompra(c.pool), json(`https://api.rugcheck.xyz/v1/tokens/${c.id}/report`), sol ? cotiza(SOL, c.id, (inv / sol) * 1e9) : null]);
  const falta = [!ac && 'sus operaciones', !rc?.token && 'el informe de RugCheck'].filter(Boolean);
  // Sin sus operaciones (GeckoTerminal saturado) se reintenta siempre; si RugCheck no la puede revisar, tras 3 intentos cuenta como veto
  if (!ac || (!rc?.token && (E.reintentos[c.id] = (E.reintentos[c.id] || 0) + 1) <= 3)) { R.decision = 'reintento'; R.falta = falta; E.rueda = null; return R; }
  const vuelta = ida?.out ? await cotiza(c.id, SOL, ida.out) : null;
  idaDe.set(R, ida); // para las compras fantasma (no se guarda en el estado ni sale en la web)

  // IMPULSO: con los datos que ya trae el Scout
  await paso('impulso');
  const ch = c.cambio / 100;
  // Si ya ha subido más de un 250 % en la última hora, llegamos tarde: en nuestras operaciones, las que perdían habían subido +214 a +335 %
  votar('impulso', ch > -0.4 && ch < REGLAS.subidaMax, ch < 0 ? 1 + ch / 0.8 : ch <= 1 ? 1 : 1 - (ch - 1) / 3.75,
    ch <= -0.4 ? `Se está desplomando: ${pc(ch)} en 1 h.` : ch >= REGLAS.subidaMax ? `Ya ha subido ${pc(ch)} en 1 h: llego tarde.` : `${pc(ch)} en 1 h.`);

  // VOLUMEN: falso si las mismas carteras se compran a sí mismas; trampa si casi nadie consigue vender
  await paso('volumen');
  const vend = c.compran ? c.venden / c.compran : 1;
  if (!ac) votar('volumen', false, 0, 'No he podido ver sus operaciones.');
  else {
    const malo = ac.mismo >= 0.5 ? `el ${Math.round(ac.mismo * 100)} % son las mismas carteras comprándose a sí mismas`
      : ac.pares >= 0.8 ? `el ${Math.round(ac.pares * 100)} % son compras y ventas idénticas al mismo tiempo`
      : c.compran >= 50 && vend < 0.1 ? `en 1 h ha habido ${c.compran} compras y solo ${c.venden} ventas` : '';
    votar('volumen', !malo, 1 - ac.pares * 0.6 - ac.mismo * 0.4 - (vend < 0.3 ? (0.3 - vend) : 0),
      malo ? `Volumen falso: ${malo}.` : `${Math.round(ac.pares * 100)} % de operaciones gemelas; ${Math.round(vend * 100)} ventas por cada 100 compras.`);
  }

  // RugCheck: un informe para Mint, Liquidez, Creador, Dueños e Insiders
  await paso('mint');
  if (!rc?.token) for (const k of ['mint', 'lp', 'dev', 'holders', 'insiders']) votar(k, false, 0, 'RugCheck no ha podido revisarla.');
  else {
    const supply = Number(rc.token.supply) || 1, known = rc.knownAccounts || {};
    votar('mint', !rc.mintAuthority && !rc.freezeAuthority, !rc.mintAuthority && !rc.freezeAuthority ? 1 : 0,
      rc.mintAuthority ? 'El creador puede fabricar más monedas.' : rc.freezeAuthority ? 'El creador puede congelar las monedas de los demás.' : 'Nadie puede fabricar ni congelar monedas.');

    await paso('lp');
    const mk = [...(rc.markets || [])].sort((a, b) => (b.lp?.quoteUSD + b.lp?.baseUSD || 0) - (a.lp?.quoteUSD + a.lp?.baseUSD || 0))[0];
    const lock = mk ? +mk.lp?.lpLockedPct || 0 : 100;
    votar('lp', lock >= 90, lock / 100, !mk ? 'Aún está en la curva de lanzamiento: nadie puede sacar el dinero.' : lock >= 90 ? `El ${Math.round(lock)} % del dinero del mercado está bloqueado o quemado.` : `Solo el ${lock.toFixed(lock < 1 ? 2 : 0)} % está bloqueado: el creador puede sacar el dinero.`);

    await paso('dev');
    const dev = (Number(rc.creatorBalance) || 0) / supply, hist = (rc.risks || []).find((x) => /creator|rugged/i.test(x.name) && x.level === 'danger');
    votar('dev', dev <= 0.1 && !hist, 1 - dev * 5 - (hist ? 1 : 0),
      hist ? `El creador tiene un historial peligroso (${hist.name}).` : dev > 0.1 ? `El creador guarda el ${Math.round(dev * 100)} % de las monedas.` : rc.creator ? `El creador guarda el ${(dev * 100).toFixed(1)} %.` : 'No se sabe quién la creó.');
    R.creator = rc.creator || null;

    await paso('holders');
    const H = (rc.topHolders || []).filter((h) => !['AMM', 'LOCKER'].includes(known[h.owner]?.type) && !['AMM', 'LOCKER'].includes(known[h.address]?.type));
    const top1 = H[0]?.pct || 0, top10 = H.slice(0, 10).reduce((a, h) => a + h.pct, 0);
    votar('holders', top1 <= 20 && top10 <= 50, 1 - Math.max(0, top10 - 15) / 35, top1 > 20 ? `Una sola cartera tiene el ${Math.round(top1)} %.` : top10 > 50 ? `Diez carteras tienen el ${Math.round(top10)} %.` : `Las diez mayores carteras tienen el ${Math.round(top10)} %.`);
    R.ballena = H[0]?.owner && H[0].owner !== rc.creator ? H[0].owner : null;

    await paso('insiders');
    const ins = (rc.topHolders || []).filter((h) => h.insider).reduce((a, h) => a + h.pct, 0), red = +rc.graphInsidersDetected || 0;
    votar('insiders', ins <= 20, 1 - ins / 25 - Math.min(red, 50) / 250, ins > 20 ? `Carteras conectadas entre sí tienen el ${Math.round(ins)} %.` : red ? `${red} carteras conectadas, con el ${Math.round(ins)} % entre las grandes.` : 'No hay carteras conectadas entre las grandes.');
  }

  // PRUEBA DE VENTA: comprar y vender al momento con Jupiter
  await paso('venta');
  if (!ida || ida.sinRuta || !vuelta || vuelta.sinRuta) votar('venta', false, 0, ida?.sinRuta || vuelta?.sinRuta ? 'Jupiter no encuentra a quién vendérsela.' : 'Jupiter no responde.');
  else {
    const back = (vuelta.out / 1e9) * sol - 2 * REGLAS.gas, perd = 1 - back / inv;
    votar('venta', perd <= REGLAS.idaVuelta, 1 - perd / 0.25, perd > REGLAS.idaVuelta ? `Comprar y vender ya mismo perdería el ${Math.round(perd * 100)} %.` : `Comprar y vender ya mismo pierde el ${(perd * 100).toFixed(1)} %.`);
    R.ida = ida.out; R.back = back;
  }

  // Consenso
  R.fase = 'executor';
  const notas = VETAN.map((k) => R.votos[k]?.nota ?? 0), vetos = VETAN.filter((k) => R.votos[k] && !R.votos[k].ok);
  R.consenso = +(notas.reduce((a, b) => a + b, 0) / notas.length).toFixed(2);
  R.vetos = vetos; R.decision = vetos.length ? 'veto' : R.consenso >= REGLAS.consenso ? 'compra' : 'poco';
  for (const k of vetos) E.rechazos[k] = (E.rechazos[k] || 0) + 1;
  E.cuenta.revisadas++; if (R.decision !== 'compra') E.cuenta.vetadas++;
  E.evaluadas.unshift({ t: Date.now(), id: c.id, nombre: c.nombre, consenso: R.consenso, vetos, decision: R.decision, vol: c.vol, votos: R.votos }); // con cada voto, para que la web repita la revisión agente a agente
  if (E.evaluadas.length > 60) E.evaluadas.length = 60;
  for (const k of vetos) decir(k, `${c.nombre}: ${R.votos[k].txt} Veto.`, 'mal');
  return R;
}

// COPIAS: cuando una moneda se pone de moda salen decenas con el mismo nombre. Si hay otra que se llama igual con 3 veces más
// dinero dentro (y volumen de verdad, no solo dinero aparcado), esta es una copia: ni pasa por la rueda (como en el bot del vídeo)
const simbolo = (s) => String(s || '').trim().replace(/^\$/, '').toLowerCase();
async function copia(c) {
  const { j } = await json(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(c.nombre)}`);
  if (!j?.pairs) return null;
  const por = {};
  for (const p of j.pairs) {
    if (p.chainId !== 'solana' || simbolo(p.baseToken?.symbol) !== simbolo(c.nombre)) continue;
    const t = (por[p.baseToken.address] ||= { liq: 0, vol: 0 }); t.liq += +p.liquidity?.usd || 0; t.vol += +p.volume?.h24 || 0;
  }
  const mia = Math.max(c.liq || 0, por[c.id]?.liq || 0);
  const otra = Object.entries(por).filter(([k, t]) => k !== c.id && t.liq >= mia * 3 && t.liq >= REGLAS.liqMin && t.vol >= t.liq * 0.1).sort((a, b) => b[1].liq - a[1].liq)[0];
  return otra ? { liq: otra[1].liq, mia } : null;
}

// ---------- Cada vuelta (30 s): Scout → rueda → Ejecutor ----------
async function cadena() {
  if (E.pausado) return;
  // Cada 3 min, esa vuelta pide a GeckoTerminal las que están en tendencia en vez de las nuevas (así no le pide más que antes;
  // la lista de nuevas cubre unos 3 min, así que saltarse una vuelta no pierde ninguna)
  const toca = !(E.tendT > Date.now() - REGLAS.tendencia * 60000);
  const j = toca ? null : await gt(`${GT}/new_pools?page=1`);
  let nuevas = 0;
  for (const x of j?.data || []) {
    const a = x.attributes;
    if (!E.watch[a.address]) nuevas++;
    E.watch[a.address] = { token: x.relationships.base_token.data.id.replace(/^solana_/, ''), nombre: limpia(a.name.replace(/ \/ .*$/, '')), creada: Date.parse(a.pool_created_at) };
  }
  // En tendencia: las que más se mueven en GeckoTerminal ahora mismo, aunque se crearan hace horas o meses (las viejas que despiertan).
  // De más de 24 h solo las que valen menos de 10 M $ (antes de que entren los grandes "calls"); así quedan fuera también ETH, ZEC y compañía.
  // Se vigilan 30 min desde la última vez que salen.
  let tend = 0;
  if (toca) {
    const tj = await gt(`${GT}/trending_pools?duration=${(E.tendN = (E.tendN || 0) + 1) % 2 ? '5m' : '1h'}`);
    if (tj?.data) {
      E.tendT = Date.now();
      for (const x of tj.data) {
        const a = x.attributes, creada = Date.parse(a.pool_created_at);
        const mc = +a.market_cap_usd || +a.fdv_usd;
        if (!(Date.now() - creada < 24 * 3600e3) && !(mc < REGLAS.tendMcap)) continue;
        if (!E.watch[a.address] || E.watch[a.address].hasta) tend++;
        E.watch[a.address] = { ...(E.watch[a.address] || { token: x.relationships.base_token.data.id.replace(/^solana_/, ''), nombre: limpia(a.name.replace(/ \/ .*$/, '')), creada }), hasta: Date.now() + 30 * 60000 };
      }
    }
  }
  for (const [k, w] of Object.entries(E.watch)) if (Date.now() > Math.max(w.creada + REGLAS.vigila * 60000, w.hasta || 0)) delete E.watch[k];
  const enTend = Object.values(E.watch).filter((w) => w.hasta && Date.now() - w.creada > REGLAS.vigila * 60000).length;
  const ids = Object.keys(E.watch).slice(-1800), pools = [];
  // DexScreener: los datos de todas a la vez (deja ~300 consultas por minuto, frente a ~30 de GeckoTerminal) y su dinero dentro es más fiable
  const lotes = []; for (let k = 0; k < ids.length; k += 30) lotes.push(ids.slice(k, k + 30));
  const rs = []; for (let k = 0; k < lotes.length; k += 10) rs.push(...await Promise.all(lotes.slice(k, k + 10).map((l) => json(`https://api.dexscreener.com/latest/dex/pairs/solana/${l.join(',')}`))));
  for (const { j: r } of rs) for (const x of r?.pairs || []) {
    const w = E.watch[x.pairAddress]; if (!w) continue;
    E.vistos[x.pairAddress] = 1;
    pools.push({ id: w.token, pool: x.pairAddress, dex: x.dexId, nombre: w.nombre, vol: +x.volume?.h1 || 0, liq: x.liquidity?.usd, cambio: +x.priceChange?.h1 || 0, compran: +x.txns?.h1?.buys || 0, venden: +x.txns?.h1?.sells || 0 });
  }
  if (!pools.length) return decir('scout', 'DexScreener no responde; lo intento en la siguiente vuelta.', 'mal');
  const ahora = Date.now();
  const cand = pools.filter((p) => p.vol >= REGLAS.volMin && (p.liq >= REGLAS.liqMin || (p.liq == null && p.dex === 'pumpfun')) && !E.negra[p.id] && !(E.espera[p.id] > ahora) && !E.abiertas.some((x) => x.id === p.id))
    .sort((a, b) => b.vol - a.vol).filter((p, i, a) => a.findIndex((q) => q.id === p.id) === i);
  decir('scout', `${j ? `${nuevas} monedas nuevas desde la última vuelta.` : toca && E.tendT > Date.now() - 60000 ? 'Esta vuelta miro las que están en tendencia.' : 'GeckoTerminal está saturado: sigo con las que ya tenía.'} Vigilo ${pools.length}: las creadas en las últimas ${REGLAS.vigila / 60} h${enTend ? ` y ${enTend} más antiguas en tendencia` : ''}${tend ? ` (${tend} nuevas en tendencia)` : ''}; ${cand.length} mueven más de 40.000 $ en 1 h con dinero dentro.`);
  E.ronda = { t: Date.now(), n: cand.length, vigiladas: pools.length };
  if (E.abiertas.length >= REGLAS.maxAbiertas) return decir('executor', `Ya tengo ${E.abiertas.length} monedas (${E.abiertas.map((p) => p.nombre).join(', ')}), el máximo. Solo las vigilo.`);
  if (!cand.length) return;
  for (const c of cand.slice(0, REGLAS.porVuelta)) {
    const inv = Math.min(E.cash, valor() * REGLAS.parte);
    const cp = await copia(c);
    if (cp) { E.espera[c.id] = Date.now() + REGLAS.descanso * 60000; decir('scout', `${c.nombre}: no la paso a la rueda, es una copia. Hay otra moneda que se llama igual con ${Math.round(cp.liq).toLocaleString('es-ES')} $ dentro, y esta solo tiene ${Math.round(cp.mia).toLocaleString('es-ES')} $.`, 'mal'); continue; }
    const R = await evaluar(c, inv);
    if (R.decision === 'reintento') { decir('scout', `${c.nombre}: aún no tengo ${R.falta.join(' ni ')}; la reviso en la siguiente vuelta.`); continue; }
    if (R.decision !== 'compra') E.espera[c.id] = Date.now() + REGLAS.descanso * 60000; // vetada: descansa antes de volver a la rueda
    if (R.decision === 'veto' && R.vetos.length === 1 && R.consenso >= 0.85) fantasma(c, R, Math.max(inv, valor() * REGLAS.parte));
    if (R.decision === 'veto') { decir('executor', `${c.nombre}: ${R.vetos.length === 1 ? 'un agente la veta' : `la vetan ${R.vetos.length} agentes`} (consenso ${R.consenso.toFixed(2)}). No compro.`, 'mal'); continue; }
    if (R.decision === 'poco') { decir('executor', `${c.nombre}: nadie la veta, pero el consenso es ${R.consenso.toFixed(2)} y hace falta ${REGLAS.consenso.toFixed(2)}. No compro.`); continue; }
    if (inv < 1) { decir('executor', 'No queda dinero libre.'); return; }
    await comprar(c, R, inv);
    if (E.abiertas.length >= REGLAS.maxAbiertas) return;
  }
}

async function comprar(c, R, inv) {
  const [cIni, bIni] = await Promise.all([R.creator ? saldo(R.creator, c.id) : null, R.ballena ? saldo(R.ballena, c.id) : null]);
  E.cash -= inv; E.costes += REGLAS.gas; E.cuenta.compradas++;
  E.abiertas.push({
    id: c.id, pool: c.pool, nombre: c.nombre, invertido: inv, qty: R.ida, valor: R.back, pico: R.back, t: Date.now(), hist: [[Date.now(), R.back]],
    consenso: R.consenso, votos: R.votos, creator: R.creator, creatorIni: cIni, ballena: R.ballena, ballenaIni: bIni, sinRuta: 0,
  });
  decir('executor', `Compro ${usd(inv)} de ${c.nombre}: nadie la veta y el consenso es ${R.consenso.toFixed(2)}. Si la vendiera ahora mismo recibiría ${usd(R.back)}.`, 'compra');
  if (cIni || bIni) decir('dev', `Vigilo ${[cIni ? 'al creador' : '', bIni ? 'a la mayor cartera' : ''].filter(Boolean).join(' y ')} de ${c.nombre}: si vende${cIni && bIni ? 'n' : ''} más de un 5 %, salimos.`);
}

function cerrar(p, recibido, motivo, castigo) {
  recibido = Math.max(0, recibido);
  E.cash += recibido; E.costes += REGLAS.gas;
  const op = { id: p.id, pool: p.pool, nombre: p.nombre, invertido: p.invertido, recibido, resultado: recibido - p.invertido, pico: p.pico, abierta: p.t, cerrada: Date.now(), motivo, consenso: p.consenso, hist: repartir(p.hist, 60) };
  E.cerradas.unshift(op); if (E.cerradas.length > 3000) E.cerradas.length = 3000;
  E.abiertas = E.abiertas.filter((x) => x !== p);
  if (castigo === 'negra') E.negra[p.id] = motivo; else E.espera[p.id] = Date.now() + REGLAS.espera * 60000;
  decir('executor', `Vendo ${p.nombre}: ${motivo}. Recibo ${usd(recibido)} (${op.resultado >= 0 ? '+' : ''}${usd(op.resultado)}, ${pc(op.resultado / p.invertido, 1)}).${castigo === 'negra' ? ' No la vuelvo a mirar.' : ` La vuelvo a revisar en ${REGLAS.espera} min.`}`, op.resultado >= 0 ? 'bien' : 'mal');
}

// ---------- Cada 5 s: las monedas compradas, con su precio de venta real ----------
const sigue = (p) => E.abiertas.includes(p);
async function vigila1(p) {
  const sol = await precioSol(), q = sol ? await cotiza(p.id, SOL, p.qty) : null;
  if (q?.sinRuta) {
    if (++p.sinRuta >= 2) cerrar(p, 0, 'Jupiter ya no encuentra a quién venderla: se han llevado el dinero', 'negra');
  } else if (q) {
    p.sinRuta = 0;
    const v = (q.out / 1e9) * sol - REGLAS.gas;
    if (v > p.valor * 10) decir('executor', `${p.nombre}: dice valer ${Math.round(v / p.valor)} veces más en ${REGLAS.mira} s. No me lo creo; sigo con el valor de antes.`, 'mal');
    else { p.valor = v; p.hist.push([Date.now(), v]); p.hist = apretar(p.hist); }
  }
  if (sigue(p)) {
    // CREADOR y mayor cartera: si venden, salimos al momento
    for (const [quien, w, ini] of [['El creador', p.creator, p.creatorIni], ['La mayor cartera', p.ballena, p.ballenaIni]]) {
      if (!sigue(p) || !w || !(ini > 0)) continue;
      const s = await saldo(w, p.id);
      if (s != null && s < ini * (1 - REGLAS.devVende)) { decir('dev', `${quien} de ${p.nombre} ha vendido el ${Math.round((1 - s / ini) * 100)} % de sus monedas. ¡Fuera!`, 'mal'); cerrar(p, p.valor, `${quien.toLowerCase()} ha empezado a vender`, 'negra'); }
    }
  }
  if (sigue(p)) {
    const activa = p.pico >= p.invertido * (1 + REGLAS.activa);
    if (!activa && p.valor <= p.invertido * (1 - REGLAS.stop)) cerrar(p, p.valor, 'cae un 12 %');
    else if (activa && p.valor <= p.pico * (1 - REGLAS.cola)) cerrar(p, p.valor, `cae un 10 % desde lo más alto (${pc(p.pico / p.invertido - 1)})`);
    else if (p.valor > p.pico) { if (!activa && p.valor >= p.invertido * (1 + REGLAS.activa)) decir('executor', `${p.nombre} ya va ${pc(p.valor / p.invertido - 1)}: la dejo correr.`, 'bien'); p.pico = p.valor; }
  }
}

async function vigilar() {
  await Promise.all([...E.abiertas].map(vigila1));
  for (const [k, t] of Object.entries(E.espera)) if (t < Date.now()) delete E.espera[k];
  E.curva.push([Date.now(), +valor().toFixed(4)]); if (E.curva.length > 20000) E.curva = aclarar(E.curva);
  await guardar();
}

(async function bucle() { while (true) { const t = Date.now(); E.fase = 'cadena'; try { await cadena(); } catch (e) { decir('scout', 'Error en la vuelta: ' + e.message, 'mal'); } E.fase = ''; E.ultimaVuelta = Date.now() - t; E.prox.scan = Math.max(Date.now() + 2000, t + REGLAS.vuelta * 1000); await guardar(); await espera(E.prox.scan - Date.now()); } })();
(async function bucle3() { while (true) { try { await vigilarF(); } catch {} await espera(10000); } })(); // compras fantasma, cada 10 s
(async function bucle2() { while (true) { try { await vigilar(); } catch (e) { decir('executor', 'Error vigilando: ' + e.message, 'mal'); } E.prox.risk = Date.now() + REGLAS.mira * 1000; await espera(REGLAS.mira * 1000); } })();

// ---------- Velas de cada moneda, para ver dónde entramos y salimos ----------
// Vienen de GeckoTerminal y se guardan en data/rueda/velas. Tres series: de 1 min (16 h alrededor de la operación), de 15 min y de 4 h (toda su vida)
const VDIR = path.join(DIR, 'velas'), SERIES = { '1m': ['minute', 1], '15m': ['minute', 15], '4h': ['hour', 4] };
let cola = Promise.resolve();
async function velas(op, serie, insistir) {
  const viva = !op.cerrada, fin = op.cerrada ? op.cerrada + 4 * 3600e3 : Infinity, f = path.join(VDIR, `${op.pool}_${serie}_${serie === '1m' ? op.abierta || op.t : 'todo'}.json`);
  let c = null; try { c = JSON.parse(await fs.readFile(f, 'utf8')); } catch {}
  const vale = (x) => x && (serie === '1m' ? x.t >= fin || Date.now() - x.t < (viva ? 20000 : 600000) : Date.now() - x.t < 1800000);
  if (vale(c)) return c;
  const [tipo, n] = SERIES[serie], antes = serie === '1m' && Date.now() > fin ? `&before_timestamp=${Math.ceil(fin / 1000)}` : '';
  // De una en una. Si GeckoTerminal está saturado, la rueda deja de preguntarle unos segundos para que entre esta
  const turno = cola.then(async () => {
    for (let k = 0; k < (insistir ? 12 : 1); k++) {
      const { status, j } = await json(`${GT}/pools/${op.pool}/ohlcv/${tipo}?aggregate=${n}&limit=1000&currency=usd${antes}`, { headers: { Accept: 'application/json' } });
      const l = j?.data?.attributes?.ohlcv_list;
      if (l) { const d = { t: Date.now(), velas: l.reverse().filter((v) => v[4] > 0) }; await fs.mkdir(VDIR, { recursive: true }); await fs.writeFile(f, JSON.stringify(d)); return d; }
      if (status === 404) return { t: Date.now(), velas: [] };
      if (insistir) { gtLibre = Date.now() + 8000; await espera(5000); }
    }
    return c;
  });
  cola = turno.catch(() => {}); return turno;
}
// Por detrás y sin prisa, va guardando las velas de las operaciones cerradas que aún no las tienen: así se abren al momento
(async function bucle4() {
  const hechas = new Set();
  while (true) {
    await espera(45000);
    try {
      if (Date.now() < gtLibre) continue;
      const o = E.cerradas.find((x) => Date.now() - x.cerrada > 300000 && !hechas.has(x.id + x.abierta)); if (!o) continue;
      const ya = await fs.access(path.join(VDIR, `${o.pool}_1m_${o.abierta}.json`)).then(() => true, () => false);
      if (ya || await velas(o, '1m', false)) hechas.add(o.id + o.abierta);
    } catch {}
  }
})();

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/estado') {
    const desde = +u.searchParams.get('desde') || 0, n = +u.searchParams.get('n') || 0, c = E.cerradas, todo = !desde || desde < E.inicio;
    const { curva, mensajes, cerradas, vistos, watch, negra, espera: esp, ...resto } = E;
    return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({
      ...resto, vistos: Object.keys(vistos).length, negra: Object.keys(negra).length, valor: valor(), ahora: Date.now(), reinicio: !!desde && desde < E.inicio,
      descripcion: AGENTES, reglas: REGLAS, vetan: VETAN,
      curva: todo ? curva : curva.filter(([t]) => t > desde),
      mensajes: mensajes.filter((m) => todo || m.n > n).slice(0, 400),
      cerradas: todo ? cerradas : cerradas.filter((x) => x.cerrada > desde),
      aciertos: c.filter((x) => x.resultado > 0).length, fallos: c.filter((x) => x.resultado <= 0).length, cerrado: c.reduce((a, x) => a + x.resultado, 0),
    }));
  }
  if (u.pathname === '/velas') {
    const id = u.searchParams.get('id'), t = +u.searchParams.get('t'), serie = u.searchParams.get('serie'), op = E.cerradas.find((x) => x.id === id && x.abierta === t) || E.abiertas.find((x) => x.id === id && x.t === t);
    if (!op || !SERIES[serie]) return res.writeHead(404).end();
    const d = await velas(op, serie, true).catch(() => null);
    return res.writeHead(d ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(d || {}));
  }
  if (req.method === 'POST' && u.pathname === '/pausa') { E.pausado = !E.pausado; decir('executor', E.pausado ? 'En pausa: no compro nada nuevo (sigo vigilando las que tengo).' : 'En marcha otra vez.'); await guardar(); return res.writeHead(204).end(); }
  if (req.method === 'POST' && u.pathname === '/reiniciar') { E = { ...nuevo(), nmsg: E.nmsg, prox: E.prox, fase: '', watch: E.watch || {} }; decir('executor', 'Empieza de nuevo con 200 $ ficticios.'); await guardar(); return res.writeHead(204).end(); }
  if (u.pathname === '/operacion.js') return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }).end(await fs.readFile(path.join(ROOT, 'src', 'operacion.js')));
  if (u.pathname === '/' || u.pathname === '/index.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await fs.readFile(path.join(ROOT, 'src', 'rueda.html')));
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`Rueda de 10 agentes (dinero ficticio): http://localhost:${PORT}`));
if (!E.mensajes.length) decir('executor', 'Empieza con 200 $ ficticios. Nada de dinero real.');
