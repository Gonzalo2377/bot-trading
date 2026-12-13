// EL BOT DEL VÍDEO «Le doy 200 $ a Grok Bot» (memecoins de Solana), en local y con DINERO FICTICIO.
// Seis agentes en cadena, como en el vídeo, con precios reales de GeckoTerminal (gratis, sin cuenta ni cartera):
//   SCOUT     mira las monedas ya "graduadas" de pump.fun (su mercado PumpSwap) cada minuto
//   FILTER    se queda con las que mueven 40.000 $ o más en la última hora (y tienen algo de dinero para comprar y vender)
//   ANALYST   las ordena de más a menos volumen y elige la primera que no tengamos
//   EXECUTOR  compra con el 10 % del dinero, contando comisión y deslizamiento
//   RISK      cada 20 s: vende si cae un 8 %; si llega a +15 %, la deja correr y vende si cae un 10 % desde lo más alto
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
const REGLAS = { capital: 200, volMin: 40000, liqMin: 10000, parte: 0.1, stop: 0.08, activa: 0.15, cola: 0.1, comision: 0.0025, deslizBase: 0.003, gas: 0.01 };
const AGENTES = {
  scout: 'Mira las monedas graduadas de pump.fun',
  filter: `Deja pasar las que mueven ≥ ${(REGLAS.volMin / 1000).toFixed(0)}.000 $ en 1 h`,
  analyst: 'Ordena por volumen y elige la primera',
  executor: 'Compra con el 10 % del dinero',
  risk: 'Stop −8 %; desde +15 %, vende si cae un 10 %',
  logger: 'Lo apunta todo',
};

const nuevo = () => ({
  inicio: Date.now(), cash: REGLAS.capital, abiertas: {}, cerradas: [], curva: [[Date.now(), REGLAS.capital]], mensajes: [],
  vistos: {}, pasan: {}, comisiones: 0, deslizamiento: 0, pausado: false, agentes: Object.fromEntries(Object.keys(AGENTES).map((k) => [k, { t: 0, txt: 'Esperando…' }])), reglas: REGLAS,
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
const valor = () => E.cash + Object.values(E.abiertas).reduce((a, p) => a + p.qty * p.ultimo, 0);
// Deslizamiento en un mercado tipo Uniswap: cuanto más grande es la compra frente al dinero del mercado, peor precio
const desliz = (inv, liq) => REGLAS.deslizBase + inv / Math.max(liq / 2, 1);

function vender(p, precio, motivo) {
  const s = desliz(p.qty * precio, p.liq), bruto = p.qty * precio, fee = bruto * REGLAS.comision + REGLAS.gas, sl = bruto * s;
  const neto = bruto - fee - sl;
  E.cash += neto; E.comisiones += fee; E.deslizamiento += sl;
  const op = { hist: (p.hist || []).filter((_, i, a) => i % Math.ceil(a.length / 60) === 0 || i === a.length - 1).concat([[Date.now(), precio]]), id: p.id, nombre: p.nombre, entrada: p.entrada, salida: precio, invertido: p.invertido, recibido: neto, resultado: neto - p.invertido, pico: p.pico, abierta: p.t, cerrada: Date.now(), motivo };
  E.cerradas.unshift(op); if (E.cerradas.length > 3000) E.cerradas.length = 3000;
  delete E.abiertas[p.id];
  decir('risk', `${p.nombre}: ${motivo}. Vendo a ${precio.toPrecision(4)} $ (${op.resultado >= 0 ? '+' : ''}${((op.resultado / p.invertido) * 100).toFixed(1)} %).`, op.resultado >= 0 ? 'bien' : 'mal');
  decir('logger', `Apunto la venta de ${p.nombre}: ${op.resultado >= 0 ? '+' : ''}${usd(op.resultado)} tras comisiones y deslizamiento.`);
}

// Cada minuto: Scout → Filter → Analyst → Executor
async function cadena() {
  if (E.pausado) return;
  const pools = [];
  for (let p = 1; p <= 3; p++) {
    const j = await pedir(`${API}/dexes/pumpswap/pools?page=${p}&sort=h24_volume_usd_desc`);
    if (!j) break;
    for (const x of j.data) { const a = x.attributes; pools.push({ id: a.address, nombre: a.name.replace(/ \/ SOL$/, ''), precio: +a.base_token_price_usd, vol: +a.volume_usd.h1, liq: +a.reserve_in_usd, cambio: +a.price_change_percentage.h1 }); }
    await espera(2500);
  }
  if (!pools.length) return decir('scout', 'GeckoTerminal no responde; lo intento en un minuto.', 'mal');
  for (const p of pools) E.vistos[p.id] = 1;
  decir('scout', `He mirado ${pools.length} monedas graduadas en PumpSwap.`);
  const ok = pools.filter((p) => p.vol >= REGLAS.volMin && p.liq >= REGLAS.liqMin && p.precio > 0);
  const sinLiq = pools.filter((p) => p.vol >= REGLAS.volMin && p.liq < REGLAS.liqMin).length;
  for (const p of ok) E.pasan[p.id] = 1;
  decir('filter', `${ok.length} pasan: más de 40.000 $ en la última hora.${sinLiq ? ` Descarto ${sinLiq} con mucho volumen pero casi sin dinero dentro (no se podría vender).` : ''}`);
  const cand = ok.filter((p) => !E.abiertas[p.id]).sort((a, b) => b.vol - a.vol);
  if (!cand.length) return decir('analyst', 'No hay ninguna nueva que no tengamos ya.');
  const elegida = cand[0];
  decir('analyst', `La que más mueve es ${elegida.nombre}: ${Math.round(elegida.vol).toLocaleString('es-ES')} $ en 1 h (${elegida.cambio >= 0 ? '+' : ''}${elegida.cambio.toFixed(0)} % en 1 h). Se la paso al Executor.`);
  const eq = valor(), inv = eq * REGLAS.parte;
  if (E.cash < inv) return decir('executor', `Sin dinero libre: hace falta ${usd(inv)} y quedan ${usd(E.cash)}. Espero a que se cierre alguna.`);
  const s = desliz(inv, elegida.liq), fee = inv * REGLAS.comision + REGLAS.gas, sl = inv * s, dentro = inv - fee - sl;
  E.cash -= inv; E.comisiones += fee; E.deslizamiento += sl;
  E.abiertas[elegida.id] = { id: elegida.id, nombre: elegida.nombre, entrada: elegida.precio, qty: dentro / elegida.precio, invertido: inv, pico: elegida.precio, ultimo: elegida.precio, liq: elegida.liq, t: Date.now(), hist: [[Date.now(), elegida.precio]] };
  decir('executor', `Compro ${usd(inv)} de ${elegida.nombre} a ${elegida.precio.toPrecision(4)} $ (comisión ${usd(fee)}, deslizamiento ${usd(sl)}).`, 'compra');
  decir('logger', `Apunto la compra de ${elegida.nombre}. Abiertas: ${Object.keys(E.abiertas).length}.`);
}

// Cada 20 s: Risk vigila las abiertas con su precio de ahora
async function vigilar() {
  const ids = Object.keys(E.abiertas), antes = E.cerradas.length;
  for (let k = 0; k < ids.length; k += 30) {
    const j = await pedir(`${API}/pools/multi/${ids.slice(k, k + 30).join(',')}`);
    if (!j) continue;
    for (const x of j.data) {
      const p = E.abiertas[x.attributes.address]; if (!p) continue;
      const precio = +x.attributes.base_token_price_usd; if (!(precio > 0)) continue;
      p.ultimo = precio; p.liq = +x.attributes.reserve_in_usd || p.liq;
      (p.hist ||= [[p.t, p.entrada]]).push([Date.now(), precio]); if (p.hist.length > 270) p.hist.splice(1, 1); // 90 min de precios para su minigráfico
      const activa = p.pico >= p.entrada * (1 + REGLAS.activa);
      if (!activa && precio <= p.entrada * (1 - REGLAS.stop)) vender(p, precio, 'cae un 8 %');
      else if (activa && precio <= p.pico * (1 - REGLAS.cola)) vender(p, precio, `cae un 10 % desde lo más alto (+${((p.pico / p.entrada - 1) * 100).toFixed(0)} %)`);
      else if (precio > p.pico) { if (!activa && precio >= p.entrada * (1 + REGLAS.activa)) decir('risk', `${p.nombre} ya va +15 %: la dejo correr.`, 'bien'); p.pico = precio; }
    }
  }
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
  if (req.method === 'POST' && u.pathname === '/reiniciar') { E = { ...nuevo(), nmsg: E.nmsg, prox: E.prox, fase: '' }; decir('logger', 'Empieza de nuevo con 200 $ ficticios.'); await guardar(); return res.writeHead(204).end(); }
  if (u.pathname === '/' || u.pathname === '/index.html') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(await fs.readFile(path.join(ROOT, 'src', 'grok.html')));
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`Bot del vídeo (dinero ficticio): http://localhost:${PORT}`));
if (!E.mensajes.length) decir('logger', 'Empieza con 200 $ ficticios. Nada de dinero real.');
