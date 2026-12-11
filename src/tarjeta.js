// La imagen de cada aviso del móvil: logo, resultado y gráfico de la operación. Se dibuja como página web y se
// "fotografía" con Chrome (en GitHub ya viene instalado). Si algo falla, devuelve null y el aviso sale solo con texto.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const NOMBRES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', LTC: 'Litecoin', DOT: 'Polkadot', PAXG: 'Oro', NEAR: 'NEAR', TRX: 'TRON', ATOM: 'Cosmos' };
export const corto = (sym) => sym.replace(/USDT$/, '');
export const nombre = (sym) => NOMBRES[corto(sym)] || corto(sym);
export const logoURL = (sym) => `https://cdn.jsdelivr.net/gh/spothq/cryptocurrency-icons@master/128/color/${corto(sym).toLowerCase()}.png`;
const n = (x, d) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: 'always' }).format(x);
export const precio = (x) => n(x, x >= 1000 ? 0 : x >= 10 ? 2 : x >= 0.1 ? 4 : 5) + ' $';
export const euros = (x, signo) => (x < 0 ? '−' : signo ? '+' : '') + n(Math.abs(x), Math.abs(x) >= 10000 ? 0 : 2) + ' €';

const H = 36e5, W = 1200, A = 600;
const C = { fondo: '#0e131a', texto: '#f3f6fa', suave: '#9aa7b6', linea: '#222b36', azul: '#4d9df6', bien: '#34c471', mal: '#ff6b6b', velaUp: '#34c471', velaDn: '#e05a5a' };

function html(d, velas, logo) {
  const fin = d.op === 'cierre';
  const gana = fin && d.pnl >= 0;
  // Velas: 1 h si la operación es corta, 4 h si es larga
  const t1 = fin ? d.exitTime + 4 * H : velas.at(-1).t + H;
  const dura = fin ? d.exitTime - d.entryTime : 0;
  const t0 = t1 - Math.max(fin ? dura * 1.7 : 10 * 24 * H, 60 * H);
  const paso = t1 - t0 > 5 * 24 * H ? 4 * H : H;
  const g = new Map();
  for (const v of velas) { if (v.t < t0 || v.t >= t1) continue; const k = Math.floor(v.t / paso) * paso, x = g.get(k); if (!x) g.set(k, { ...v, t: k }); else { x.h = Math.max(x.h, v.h); x.l = Math.min(x.l, v.l); x.c = v.c; } }
  const cs = [...g.values()];
  if (cs.length < 5) return null;
  const niveles = fin
    ? [{ v: d.entry, t: 'Entrada', c: C.azul }, { v: d.exit, t: 'Salida', c: gana ? C.bien : C.mal }]
    : [{ v: d.tp, t: 'Objetivo', c: C.bien }, { v: d.entry, t: 'Entrada', c: C.azul }, { v: d.stop, t: 'Stop', c: C.mal }].filter((x) => x.v != null);
  const T = 218, B = A - 34, L = 40, R = W - 266;
  let lo = Math.min(...cs.map((v) => v.l), ...niveles.map((x) => x.v)), hi = Math.max(...cs.map((v) => v.h), ...niveles.map((x) => x.v));
  const m = (hi - lo) * 0.05 || hi * 0.01; lo -= m; hi += m;
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (B - T), x = (t) => L + ((t - t0) / (t1 - t0)) * (R - L);
  const ancho = Math.max(3, ((R - L) * paso) / (t1 - t0) * 0.62);
  let s = '';
  if (!fin) { // zona de ganancia y de pérdida
    const x0 = x(t1 - (t1 - t0) * 0.16);
    if (d.tp != null) s += `<rect x="${x0}" y="${Math.min(y(d.tp), y(d.entry))}" width="${R - x0}" height="${Math.abs(y(d.tp) - y(d.entry))}" fill="${C.bien}" opacity=".16"/>`;
    s += `<rect x="${x0}" y="${Math.min(y(d.stop), y(d.entry))}" width="${R - x0}" height="${Math.abs(y(d.stop) - y(d.entry))}" fill="${C.mal}" opacity=".18"/>`;
  }
  for (const v of cs) {
    const X = x(v.t + paso / 2), up = v.c >= v.o, c = up ? C.velaUp : C.velaDn;
    s += `<line x1="${X}" x2="${X}" y1="${y(v.h)}" y2="${y(v.l)}" stroke="${c}" stroke-width="2"/><rect x="${X - ancho / 2}" y="${y(Math.max(v.o, v.c))}" width="${ancho}" height="${Math.max(2, Math.abs(y(v.o) - y(v.c)))}" rx="2" fill="${c}"/>`;
  }
  // etiquetas de precio a la derecha, separadas para que no se pisen
  const alto = 62, tags = niveles.map((z) => ({ ...z, y: y(z.v) })).sort((a, b) => a.y - b.y);
  for (let i = 0; i < tags.length; i++) tags[i].ty = Math.max(tags[i].y, T + alto / 2 - 20, i ? tags[i - 1].ty + alto + 6 : -1e9);
  for (let i = tags.length - 1, tope = A - alto / 2 - 8; i >= 0; i--) { tags[i].ty = Math.min(tags[i].ty, tope); tope = tags[i].ty - alto - 6; }
  for (const z of tags) s += `<line x1="${L}" x2="${R}" y1="${z.y}" y2="${z.y}" stroke="${z.c}" stroke-width="3" stroke-dasharray="10 8"/><line x1="${R}" y1="${z.y}" x2="${R + 18}" y2="${z.ty}" stroke="${z.c}" stroke-width="3"/><rect x="${R + 18}" y="${z.ty - alto / 2}" width="208" height="${alto}" rx="12" fill="${C.fondo}" stroke="${z.c}" stroke-width="3"/><text x="${R + 34}" y="${z.ty - 6}" font-size="21" fill="${C.suave}">${z.t}</text><text x="${R + 34}" y="${z.ty + 21}" font-size="26" font-weight="700" fill="${C.texto}">${precio(z.v)}</text>`;
  if (fin) for (const [t, v, c] of [[d.entryTime, d.entry, C.azul], [d.exitTime, d.exit, gana ? C.bien : C.mal]]) s += `<circle cx="${x(t)}" cy="${y(v)}" r="13" fill="${c}" stroke="${C.fondo}" stroke-width="5"/>`;
  const pill = fin ? (d.side === 'short' ? 'Corto cerrado' : 'Compra cerrada') : d.side === 'short' ? 'Venta en corto' : 'Compra';
  const pc = fin ? (gana ? C.bien : C.mal) : d.side === 'short' ? C.mal : C.bien;
  const dcha = fin
    ? `<div class="gr" style="color:${pc}">${euros(d.pnl, true)}</div>`
    : `<div class="dos"><div><i>Si sale bien</i><b style="color:${C.bien}">${d.gana == null ? 'lo que suba' : euros(d.gana, true)}</b></div><div><i>Si sale mal</i><b style="color:${C.mal}">${euros(-d.pierde)}</b></div></div>`;
  return `<!doctype html><meta charset="utf-8"><style>*{margin:0;box-sizing:border-box}html,body{background:${C.fondo};overflow:hidden}
body{width:${W}px;height:${A}px;font-family:"Segoe UI",Roboto,"Noto Sans","Liberation Sans",Arial,sans-serif;color:${C.texto};position:relative;font-variant-numeric:tabular-nums}
.cab{position:absolute;left:40px;right:40px;top:40px;display:flex;align-items:center;gap:26px;height:120px}
.logo{width:112px;height:112px;border-radius:50%;flex:none}.letra{background:${C.azul};display:grid;place-items:center;font-size:52px;font-weight:700}
h1{font-size:60px;line-height:1.1;letter-spacing:-1.5px}.pill{display:inline-block;margin-top:8px;padding:5px 18px;border-radius:99px;font-size:27px;font-weight:700;color:${pc};border:3px solid ${pc}}
.der{margin-left:auto;text-align:right}.gr{font-size:96px;font-weight:800;letter-spacing:-3px}
.dos{display:flex;gap:44px}.dos i{display:block;font-style:normal;font-size:26px;color:${C.suave}}.dos b{font-size:54px;letter-spacing:-1.5px}
svg{position:absolute;inset:0}</style><body><svg width="${W}" height="${A}" font-family="inherit"><line x1="40" x2="${W - 40}" y1="188" y2="188" stroke="${C.linea}" stroke-width="2"/>${s}</svg>
<div class="cab">${logo ? `<img class="logo" src="${logo}">` : `<div class="logo letra">${corto(d.sym)[0]}</div>`}<div><h1>${nombre(d.sym)}</h1><span class="pill">${pill}</span></div><div class="der">${dcha}</div></div></body>`;
}

const chrome = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((f) => f && existsSync(f));

// d: los datos de la operación (los que guarda papertrader.js en cada evento). velas: velas de 1 h de esa moneda.
export async function tarjeta(d, velas) {
  let dir;
  try {
    const exe = chrome();
    if (!exe || !velas?.length) return null;
    let logo = null;
    try { const r = await fetch(logoURL(d.sym), { signal: AbortSignal.timeout(8000) }); if (r.ok) logo = 'data:image/png;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64'); } catch {}
    const page = html(d, velas, logo);
    if (!page) return null;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'aviso-'));
    const f = path.join(dir, 'a.html'), png = path.join(dir, 'a.png');
    await fs.writeFile(f, page);
    await new Promise((ok, mal) => execFile(exe, ['--headless', '--disable-gpu', '--no-sandbox', '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${path.join(dir, 'perfil')}`, `--window-size=${W},${A}`, `--screenshot=${png}`, pathToFileURL(f).href], { timeout: 40000, windowsHide: true }, (e) => (existsSync(png) ? ok() : mal(e || new Error('Chrome no hizo la foto')))));
    return await fs.readFile(png);
  } catch (e) {
    console.log(`Aviso sin imagen (${String(e.message).slice(0, 120)})`);
    return null;
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
  }
}
