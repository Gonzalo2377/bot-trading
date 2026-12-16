// Ventana con el gráfico de velas de una moneda y dónde entró y salió el bot. La usa la web de la rueda (se sirve en /operacion.js).
//   const v = VisorOperacion({ lista: () => [...operaciones], reglas: () => ({ stop, activa }), avatar: (nombre) => html });  v.abrir(operacion)
// Cada operación: { id, pool, nombre, abierta, cerrada (null si sigue comprada), invertido, recibido, resultado, pico, motivo, hist: [[t, valor]] }
// Rueda del ratón: acercar y alejar · arrastrar: mover · flechas: anterior y siguiente · Esc: cerrar
(() => {
  const MIN = 60000, TF = [[1, '1 min'], [5, '5 min'], [15, '15 min'], [60, '1 h'], [240, '4 h']];
  const C = { sube: '#22c55e', baja: '#f23645', texto: '#f4eee7', suave: '#b3a698', flojo: '#8d8072', linea: 'rgba(255,225,190,.07)', fondo: '#0f0d0b', compra: '#ff8a1f', caja: '#1d1813' };
  const css = `
    dialog.vo { width: min(1280px, calc(100vw - 24px)); height: min(840px, calc(100vh - 24px)); max-width: none; max-height: none; padding: 0; border: 1px solid #3a3027; border-radius: 20px; background: ${C.fondo}; color: ${C.texto}; font: 13px/1.45 var(--mono, monospace); overflow: hidden; }
    dialog.vo::backdrop { background: rgba(4,3,2,.74); backdrop-filter: blur(5px); } dialog.vo[open] { display: flex; flex-direction: column; animation: voin .28s cubic-bezier(.2,0,0,1); } @keyframes voin { from { opacity: 0; transform: translateY(14px) scale(.985); } }
    .vo button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 0; } .vo button:focus-visible { outline: 2px solid ${C.compra}; outline-offset: 2px; }
    .vo .cab { display: flex; align-items: center; gap: 12px; padding: 16px 18px 0 22px; } .vo .cab .av { width: 34px; height: 34px; font-size: 12px; } .vo .cab h3 { margin: 0; font: 800 22px/1.15 var(--sans, sans-serif); letter-spacing: -.4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .vo .cab p { margin: 1px 0 0; color: ${C.suave}; font-size: 12px; } .vo .cab > div:first-of-type { min-width: 0; }
    .vo .res { margin-left: auto; text-align: right; white-space: nowrap; } .vo .res b { display: block; font: 800 24px/1.1 var(--sans, sans-serif); letter-spacing: -.5px; font-variant-numeric: tabular-nums; } .vo .up { color: #36d98a; } .vo .dn { color: #ff6573; }
    .vo .nav { display: flex; gap: 6px; margin-left: 8px; } .vo .nav button { width: 34px; height: 34px; border-radius: 10px; border: 1px solid #3a3027; display: grid; place-items: center; color: ${C.suave}; transition: border-color .12s, color .12s, transform .1s; } .vo .nav button:hover { color: ${C.texto}; border-color: ${C.compra}; } .vo .nav button:active { transform: scale(.95); } .vo .nav button:disabled { opacity: .35; pointer-events: none; } .vo .nav svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
    .vo .dat { display: grid; grid-template-columns: repeat(5, auto) minmax(0, 1fr); gap: 4px 30px; padding: 14px 22px 13px; border-bottom: 1px solid #272019; } .vo .dat span { display: block; color: ${C.flojo}; font-size: 11.5px; } .vo .dat b { font: 650 14.5px/1.35 var(--sans, sans-serif); font-variant-numeric: tabular-nums; } .vo .dat div:last-child b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .vo .her { display: flex; align-items: center; gap: 10px 14px; flex-wrap: wrap; padding: 11px 18px 8px 22px; } .vo .gr { display: inline-flex; border: 1px solid #3a3027; border-radius: 10px; padding: 2px; } .vo .gr button { padding: 5px 11px; border-radius: 7px; color: ${C.suave}; font-size: 12px; transition: background .12s, color .12s; } .vo .gr button:hover { color: ${C.texto}; } .vo .gr button[aria-pressed=true] { background: rgba(255,138,31,.17); color: #ffb35c; } .vo .gr button:disabled { opacity: .35; pointer-events: none; }
    .vo .ohl { margin-left: auto; font-size: 12px; color: ${C.flojo}; white-space: nowrap; font-variant-numeric: tabular-nums; } .vo .ohl b { font-weight: 600; margin-right: 9px; }
    .vo .lie { flex: 1; min-height: 0; position: relative; } .vo canvas { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; } .vo canvas.mov { cursor: grabbing; }
    .vo .av2 { position: absolute; left: 22px; top: 8px; padding: 6px 12px; border-radius: 9px; background: ${C.caja}; border: 1px solid #3a3027; color: ${C.suave}; font-size: 12px; pointer-events: none; } .vo .av2:empty { display: none; }
    .vo .av2.esp::before { content: ''; display: inline-block; width: 9px; height: 9px; margin-right: 8px; border-radius: 50%; border: 2px solid ${C.compra}; border-top-color: transparent; animation: vog .8s linear infinite; vertical-align: -1px; } @keyframes vog { to { transform: rotate(360deg); } }
    @media (max-width: 820px) { .vo .dat { grid-template-columns: repeat(3, 1fr); gap: 6px 14px; padding-top: 8px; } .vo .dat div:last-child { grid-column: 1 / -1; } .vo .dat div:last-child b { white-space: normal; } .vo .ohl { margin: 0; white-space: normal; } .vo .cab { flex-wrap: wrap; gap: 8px 10px; padding: 12px 12px 0 16px; } .vo .cab > div:first-of-type { flex: 1 1 0; } .vo .cab h3 { font-size: 19px; } .vo .cab p { font-size: 11.5px; } .vo .res { margin-left: 0; order: 5; flex-basis: 100%; text-align: left; } .vo .res b { display: inline; margin-right: 10px; } .vo .nav { margin-left: auto; } .vo .dat, .vo .her { padding-left: 16px; padding-right: 12px; } }
    @media (prefers-reduced-motion: reduce) { dialog.vo[open] { animation: none; } }`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (x, d = 2) => Math.abs(x).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = (x, s) => (x < 0 ? '−' : s && x > 0 ? '+' : '') + nf(x) + ' $', pct = (x, d = 1) => (x < 0 ? '−' : x > 0 ? '+' : '') + nf(x * 100, d) + ' %';
  const precio = (p) => { if (!(p > 0)) return '0'; const d = p >= 1 ? (p >= 100 ? 2 : 4) : Math.min(14, 3 - Math.floor(Math.log10(p))); return p.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }); };
  const hm = (t) => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }), hms = (t) => new Date(t).toLocaleTimeString('es-ES');
  const dia = (t) => new Date(t).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  const dura = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : s < 3600 ? Math.floor(s / 60) + ' min ' + (s % 60 ? s % 60 + ' s' : '') : s < 86400 ? Math.floor(s / 3600) + ' h ' + Math.floor(s % 3600 / 60) + ' min' : Math.floor(s / 86400) + ' d ' + Math.floor(s % 86400 / 3600) + ' h'; };
  const mediana = (a) => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null;

  // Junta velas en otras más largas y rellena los ratos sin operaciones (la vela se queda plana en el último precio, como en cualquier gráfico)
  function juntar(base, paso) {
    const out = []; let u = null;
    for (const [s, o, h, l, c, v] of base) {
      const t = Math.floor(s * 1000 / paso) * paso;
      if (u && u.t === t) { u.h = Math.max(u.h, h); u.l = Math.min(u.l, l); u.c = c; u.v += v; continue; }
      if (u && (t - u.t) / paso < 3000) for (let k = u.t + paso; k < t; k += paso) out.push({ t: k, o: u.c, h: u.c, l: u.c, c: u.c, v: 0 });
      out.push(u = { t, o, h, l, c, v });
    }
    return out;
  }

  window.VisorOperacion = ({ lista, reglas, avatar }) => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: css }));
    const D = document.createElement('dialog'); D.className = 'vo'; D.setAttribute('aria-label', 'Gráfico de la operación');
    D.innerHTML = `<div class="cab"></div><div class="dat"></div>
      <div class="her"><div class="gr" role="group" aria-label="Qué se ve"><button data-v="todo">Toda la moneda</button><button data-v="op">Nuestra operación</button></div><div class="gr" role="group" aria-label="Duración de cada vela">${TF.map(([m, n]) => `<button data-tf="${m}">${n}</button>`).join('')}</div><div class="ohl"></div></div>
      <div class="lie"><canvas></canvas><div class="av2" role="status"></div></div>`;
    document.body.append(D);
    const q = (s) => D.querySelector(s), cv = q('canvas'), cx = cv.getContext('2d');
    let O = null, S = {}, cache = {}, V = null, tf = 5, modo = 'todo', raton = null, factor = null, pide = 0, ocupado = false, G = null, reloj = 0;

    const serie = (m) => { const b = m >= 240 && S['4h'] ? '4h' : m >= 15 && S['15m'] ? '15m' : S['1m'] ? '1m' : S['15m'] ? '15m' : '4h'; const k = b + m; return S[b]?.length ? (cache[k] ||= juntar(S[b], m * MIN)) : []; };
    const tramo = () => { const x = Object.values(S).filter((a) => a?.length); if (!x.length) { const h = O.hist; return [h[0][0], Math.max(h.at(-1)[0], O.cerrada || 0)]; } return [Math.min(...x.map((a) => a[0][0])) * 1000, Math.max(...x.map((a) => a.at(-1)[0])) * 1000 + MIN]; };
    // ¿Hay velas de 1 min para todo este trozo? (solo cubren 16 h alrededor de la operación)
    const cabe = (a, b) => { const v = S['1m'], l = S['15m']; return !v?.length || !l?.length || (a >= v[0][0] * 1000 - 15 * MIN && (b <= v.at(-1)[0] * 1000 + 30 * MIN || v.at(-1)[0] >= l.at(-1)[0])); };
    const autoTf = (ms) => { const n = Math.max(60, (cv.clientWidth - 90) / 7); return (TF.find(([m]) => ms / (m * MIN) <= n && (m >= 15 || cabe(V.a, V.b))) || TF.at(-1))[0]; };
    function ver(que) {
      modo = que; const [a, b] = tramo(), fin = O.cerrada || Date.now();
      if (que === 'op') { const aire = Math.max(12 * MIN, (fin - O.abierta) * 1.2); V = { a: O.abierta - aire, b: fin + aire }; } else { const m = Math.max((b - a) * .03, 2 * MIN); V = { a: a - m, b: b + m }; }
      tf = autoTf(V.b - V.a); pintar();
    }
    // El bot apunta lo que le darían por la moneda, en dólares. Comparándolo con las velas se sabe a qué precio equivale cada dólar
    function calibrar() {
      const v = S['1m'] || []; factor = null; if (!v.length) return;
      const m = new Map(v.map((x) => [x[0] * 1000, x])), r = [];
      for (const [t, val] of O.hist) { const x = m.get(Math.floor(t / MIN) * MIN); if (x && val > 0) r.push((x[1] + (x[4] - x[1]) * ((t % MIN) / MIN)) / val); }
      if (!r.length) { const x = [...v].reverse().find((y) => y[0] * 1000 <= O.abierta) || v[0]; r.push(x[4] / O.hist[0][1]); }
      factor = mediana(r);
    }

    function cabecera() {
      const L = lista(), i = L.findIndex((x) => x.id === O.id && x.abierta === O.abierta), viva = !O.cerrada, val = viva ? O.valor : O.recibido, res = val - O.invertido, cl = res >= 0 ? 'up' : 'dn';
      q('.cab').innerHTML = `${avatar(O.nombre)}<div><h3>$${esc(O.nombre.toUpperCase())}</h3><p>${viva ? 'Comprada ahora' : `Vendida el ${dia(O.cerrada)} a las ${hm(O.cerrada)}`} · <a href="https://dexscreener.com/solana/${encodeURIComponent(O.pool)}" target="_blank" rel="noopener noreferrer" style="color:#ffb35c">ver en DexScreener</a></p></div>
        <div class="res ${cl}"><b>${usd(res, true)}</b>${pct(res / O.invertido)}</div>
        <div class="nav"><button data-n="-1" aria-label="Operación más reciente" title="Más reciente (←)" ${i <= 0 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><button data-n="1" aria-label="Operación más antigua" title="Más antigua (→)" ${i < 0 || i >= L.length - 1 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button><button data-x aria-label="Cerrar" title="Cerrar (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;
      let luego = '';
      if (!viva && factor && S['1m']) {
        const d = S['1m'].filter((x) => x[0] * 1000 > O.cerrada), una = d.filter((x) => x[0] * 1000 <= O.cerrada + 60 * MIN).at(-1), sale = factor * O.recibido;
        if (una && sale > 0 && Date.now() - O.cerrada > 60 * MIN) { const k = una[4] / sale - 1; luego = `<div><span>1 h después de vender</span><b class="${k > 0 ? 'up' : 'dn'}">valía ${pct(k, 0)}</b></div>`; }
      }
      q('.dat').innerHTML = `<div><span>Compra, ${hms(O.abierta)}</span><b>${usd(O.invertido)}</b></div><div><span>${viva ? 'Ahora te darían' : `Venta, ${hms(O.cerrada)}`}</span><b>${usd(val)}</b></div><div><span>${viva ? 'Llevas dentro' : 'Estuvo dentro'}</span><b>${dura((O.cerrada || Date.now()) - O.abierta)}</b></div><div><span>Lo más alto que llegó</span><b>${pct(O.pico / O.invertido - 1)}</b></div>${luego || '<div></div>'}<div><span>${viva ? 'Cuándo venderá' : 'Por qué vendió'}</span><b title="${esc(O.motivo || '')}">${viva ? 'Cuando toque una de sus reglas' : esc(O.motivo[0].toUpperCase() + O.motivo.slice(1))}</b></div>`;
    }

    function pintar() {
      if (!D.open || !O || !V) return;
      const W = cv.clientWidth, H = cv.clientHeight, dp = devicePixelRatio || 1; if (!W || !H) return;
      if (cv.width !== Math.round(W * dp) || cv.height !== Math.round(H * dp)) { cv.width = Math.round(W * dp); cv.height = Math.round(H * dp); }
      cx.setTransform(dp, 0, 0, dp, 0, 0); cx.clearRect(0, 0, W, H);
      const fuente = (n, p = 500) => { cx.font = `${p} ${n}px "JetBrains Mono", Consolas, monospace`; };
      const der = 96, pl = 10, aba = 28, arr = 34, hv = 46, w = W - der - pl, y1 = H - aba - hv - 8, paso = tf * MIN, X = (t) => pl + ((t - V.a) / (V.b - V.a)) * w;
      const todas = serie(tf), K = todas.filter((k) => k.t + paso > V.a && k.t < V.b), val = factor || 1, fin = O.cerrada || Date.now(), hist = O.cerrada ? O.hist.concat([[O.cerrada, O.recibido]]) : O.hist, cerca = V.b - V.a < 8 * 3600e3;
      // Escala: lo que se ve. Si se ha multiplicado mucho, escala logarítmica (si no, los primeros minutos serían una raya)
      const py = K.flatMap((k) => [k.h, k.l]); if (!K.length || (cerca && O.abierta < V.b && fin > V.a)) for (const [t, v] of hist) if (t >= V.a && t <= V.b && v > 0) py.push(v * val);
      if (cerca && O.abierta < V.b && fin > V.a) py.push(O.invertido * val);
      if (!py.length) { G = null; return; }
      let lo = Math.min(...py), hi = Math.max(...py); const log = lo > 0 && hi / lo > 6, f = log ? Math.log : (x) => x, g = log ? Math.exp : (x) => x; let a = f(lo), b = f(hi); const m = (b - a) * .07 || Math.abs(b) * .02 || 1; a -= m; b += m; if (!log) a = Math.max(0, a);
      const Y = (p) => arr + (1 - (f(Math.max(p, 1e-30)) - a) / (b - a)) * (y1 - arr), P = (y) => g(a + (1 - (y - arr) / (y1 - arr)) * (b - a));
      // Cuadrícula
      fuente(11); cx.textBaseline = 'middle'; cx.lineWidth = 1;
      for (let i = 0; i <= 5; i++) { const y = Math.round(arr + (y1 - arr) * i / 5) + .5; cx.strokeStyle = C.linea; cx.beginPath(); cx.moveTo(pl, y); cx.lineTo(pl + w, y); cx.stroke(); cx.fillStyle = C.flojo; cx.textAlign = 'left'; cx.fillText(factor ? precio(P(y)) : nf(P(y)) + ' $', pl + w + 8, y); }
      const cand = [1, 2, 5, 10, 15, 30, 60, 120, 240, 360, 720, 1440, 2880, 7200, 14400, 43200].map((x) => x * MIN), pt = cand.find((x) => (V.b - V.a) / x <= w / 105) || cand.at(-1), z = new Date().getTimezoneOffset() * MIN;
      cx.textAlign = 'center'; let ud = '';
      for (let t = Math.ceil((V.a - z) / pt) * pt + z; t < V.b; t += pt) { const x = Math.round(X(t)) + .5; if (x < pl + 24 || x > pl + w - 24) continue; cx.strokeStyle = C.linea; cx.beginPath(); cx.moveTo(x, arr); cx.lineTo(x, H - aba); cx.stroke(); const d = dia(t), nd = d !== ud; ud = d; cx.fillStyle = nd ? C.suave : C.flojo; cx.fillText(pt >= 1440 * MIN || (nd && V.b - V.a > 20 * 3600e3) ? d : hm(t), x, H - 12); }
      cx.save(); cx.beginPath(); cx.rect(pl, 0, w, H - aba); cx.clip();
      // Rato en el que la tuvimos
      const xa = X(O.abierta), xb = X(fin), gana = (O.cerrada ? O.recibido : O.valor) >= O.invertido, tono = gana ? '34,197,94' : '242,54,69';
      cx.fillStyle = `rgba(${tono},.10)`; cx.fillRect(xa, arr, Math.max(xb - xa, 2), H - aba - arr);
      // Volumen y velas
      const cw = (paso / (V.b - V.a)) * w, cu = Math.max(1, cw * .68), vm = Math.max(...K.map((k) => k.v), 1);
      for (const k of K) { const x = X(k.t) + (cw - cu) / 2, s = k.c >= k.o; cx.fillStyle = s ? 'rgba(34,197,94,.28)' : 'rgba(242,54,69,.28)'; const h = (k.v / vm) * hv; if (k.v) cx.fillRect(x, H - aba - h, cu, h); }
      for (const k of K) {
        const x = X(k.t), s = k.c >= k.o, c = s ? C.sube : C.baja, yo = Y(k.o), yc = Y(k.c); cx.fillStyle = cx.strokeStyle = c;
        const xm = Math.round(x + cw / 2) + .5; cx.lineWidth = 1; if (k.h > k.l) { cx.beginPath(); cx.moveTo(xm, Y(k.h)); cx.lineTo(xm, Y(k.l)); cx.stroke(); }
        cx.fillRect(cu > 3 ? Math.round(x + (cw - cu) / 2) : x + (cw - cu) / 2, Math.min(yo, yc), cu > 3 ? Math.max(1, Math.round(cu)) : cu, Math.max(1.2, Math.abs(yo - yc)));
      }
      // Lo que iba viendo el bot, cada 5 segundos
      if (V.b - V.a < 150 * MIN || !K.length) { cx.beginPath(); hist.forEach(([t, v], i) => cx[i ? 'lineTo' : 'moveTo'](X(t), Y(v * val))); cx.strokeStyle = '#fff'; cx.globalAlpha = .85; cx.lineWidth = 1.6; cx.lineJoin = 'round'; cx.stroke(); cx.globalAlpha = 1; }
      // Líneas de referencia, solo de cerca
      const R = reglas(), refs = cerca && xb - xa > 40 ? [[O.invertido, 'ni ganas ni pierdes', '#ffb35c'], [O.invertido * (1 - R.stop), `stop −${Math.round(R.stop * 100)} %`, C.baja], [O.invertido * (1 + R.activa), `+${Math.round(R.activa * 100)} %: la deja correr`, C.sube]] : [];
      fuente(11, 600); cx.textAlign = 'left';
      const usados = []; for (const [v, t, c] of refs) { const y = Y(v * val); if (y < arr || y > y1) continue; cx.setLineDash([2, 5]); cx.strokeStyle = c; cx.globalAlpha = .75; cx.beginPath(); cx.moveTo(pl, y); cx.lineTo(pl + w, y); cx.stroke(); cx.setLineDash([]); cx.globalAlpha = 1; if (usados.every((u) => Math.abs(u - y) > 15)) { usados.push(y); cx.fillStyle = c; cx.fillText(t, pl + 6, y - 8); } }
      // Otras veces que compramos esta misma moneda
      const aTri = (x, y, arriba, c, r = 5) => { cx.beginPath(); cx.moveTo(x, y); cx.lineTo(x - r, y + (arriba ? r * 1.6 : -r * 1.6)); cx.lineTo(x + r, y + (arriba ? r * 1.6 : -r * 1.6)); cx.closePath(); cx.fillStyle = c; cx.fill(); };
      const en = (t) => { let u = null; for (const k of K) { if (k.t > t) break; u = k; } return u; };
      for (const o of lista()) if (o.id === O.id && o.abierta !== O.abierta) { for (const [t, c, arriba] of [[o.abierta, C.compra, true], [o.cerrada, o.resultado >= 0 ? '#36d98a' : '#ff6573', false]]) { const k = t && en(t); if (!k || t < V.a || t > V.b) continue; cx.globalAlpha = .7; aTri(X(t), arriba ? Y(k.l) + 5 : Y(k.h) - 5, arriba, c, 4.5); cx.globalAlpha = 1; } }
      // Entrada y salida
      const marca = (t, v, txt, c, ct, abajo) => {
        const x = X(t), y = Math.min(Math.max(Y(v * val), arr + 4), y1 - 4); if (x < pl - 2 || x > pl + w + 2) return;
        fuente(12, 800); const an = cx.measureText(txt).width + 20, al = 25, k = en(t), borde = abajo ? Math.max(y, k ? Y(k.l) : y) : Math.min(y, k ? Y(k.h) : y);
        let ly = abajo ? borde + 24 : borde - 24 - al; if (ly + al > y1 + hv) ly = y1 + hv - al; if (ly < 4) ly = 4;
        const lado = xb - xa < an + 12 ? (abajo ? x - an + 14 : x - 14) : x - an / 2, lx = Math.min(Math.max(lado, pl + 4), pl + w - an - 4);
        cx.strokeStyle = c; cx.lineWidth = 1.6; cx.beginPath(); cx.moveTo(x, y); cx.lineTo(x, abajo ? ly : ly + al); cx.stroke();
        cx.fillStyle = c; cx.beginPath(); cx.roundRect(lx, ly, an, al, 7); cx.fill(); cx.fillStyle = ct; cx.textAlign = 'left'; cx.textBaseline = 'middle'; cx.fillText(txt, lx + 10, ly + al / 2 + .5);
        cx.beginPath(); cx.arc(x, y, 5.5, 0, 7); cx.fillStyle = c; cx.fill(); cx.lineWidth = 2; cx.strokeStyle = C.fondo; cx.stroke();
      };
      marca(O.abierta, O.hist[0][1], `COMPRA ${hm(O.abierta)}`, C.compra, '#1a0d00', true);
      if (O.cerrada) { const r = O.resultado; marca(O.cerrada, O.recibido, `VENTA ${hm(O.cerrada)}  ${pct(r / O.invertido)}`, r >= 0 ? '#36d98a' : '#ff4d5e', r >= 0 ? '#032313' : '#fff', false); }
      cx.restore();
      // Último precio
      const ul = K.at(-1); if (ul) { const y = Y(ul.c), c = ul.c >= ul.o ? C.sube : C.baja; cx.setLineDash([3, 3]); cx.strokeStyle = c; cx.globalAlpha = .6; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(pl, y); cx.lineTo(pl + w, y); cx.stroke(); cx.setLineDash([]); cx.globalAlpha = 1; etiqueta(y, precio(ul.c), c, '#fff'); }
      function etiqueta(y, txt, fondo, col) { fuente(11, 700); cx.fillStyle = fondo; cx.beginPath(); cx.roundRect(pl + w + 3, y - 10, der - 7, 20, 5); cx.fill(); cx.fillStyle = col; cx.textAlign = 'left'; cx.fillText(txt, pl + w + 8, y + .5); }
      // Cruz del ratón y datos de la vela
      let k = ul;
      if (raton && raton.x > pl && raton.x < pl + w && raton.y > 0 && raton.y < H - aba) {
        const t = V.a + ((raton.x - pl) / w) * (V.b - V.a); k = en(t) || K[0] || ul; const x = k ? X(k.t + paso / 2) : raton.x;
        cx.strokeStyle = 'rgba(255,255,255,.32)'; cx.setLineDash([4, 4]); cx.lineWidth = 1; cx.beginPath(); cx.moveTo(x, arr); cx.lineTo(x, H - aba); cx.moveTo(pl, raton.y); cx.lineTo(pl + w, raton.y); cx.stroke(); cx.setLineDash([]);
        if (raton.y < y1 + 4) etiqueta(raton.y, factor ? precio(P(raton.y)) : nf(P(raton.y)) + ' $', '#3a3027', C.texto);
        const txt = `${dia(k ? k.t : t)} ${hm(k ? k.t : t)}`; fuente(11, 700); const an = cx.measureText(txt).width + 14, tx = Math.min(Math.max(x - an / 2, pl), pl + w - an); cx.fillStyle = '#3a3027'; cx.beginPath(); cx.roundRect(tx, H - aba + 5, an, 20, 5); cx.fill(); cx.fillStyle = C.texto; cx.textAlign = 'left'; cx.fillText(txt, tx + 7, H - aba + 15.5);
      }
      const c = k && (k.c >= k.o ? 'up' : 'dn'); q('.ohl').innerHTML = k ? `Abre <b class="${c}">${precio(k.o)}</b>Máx <b class="${c}">${precio(k.h)}</b>Mín <b class="${c}">${precio(k.l)}</b>Cierra <b class="${c}">${precio(k.c)}</b><b class="${c}" style="margin:0">${pct(k.c / k.o - 1)}</b>` : '';
      D.querySelectorAll('[data-tf]').forEach((x) => x.setAttribute('aria-pressed', +x.dataset.tf === tf)); D.querySelectorAll('[data-v]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.v === modo));
      G = { pl, w };
    }

    const aviso = (t, esp) => { const e = q('.av2'); e.textContent = t; e.className = 'av2' + (esp ? ' esp' : ''); };
    async function traer(s) { const r = await fetch(`/velas?id=${encodeURIComponent(O.id)}&t=${O.abierta}&serie=${s}`); if (!r.ok) throw new Error(r.status); return (await r.json()).velas || []; }
    async function cargar(primera) {
      const yo = ++pide; ocupado = true; if (primera) aviso('Trayendo las velas de la moneda…', true);
      try {
        const v = await traer('1m'); if (yo !== pide) return;
        S['1m'] = v; cache = {}; calibrar(); cabecera(); if (primera) ver('todo'); else pintar();
        if (!v.length) return ocupado = false, aviso('No hay velas guardadas de esta moneda: se ve solo lo que apuntó el bot');
        // Las de 1 min llegan hasta 4 h después de vender. Para ver toda su vida, pide también las de 15 min (y las de 4 h si no cabe)
        for (const s of ['15m', '4h']) { if (!primera || (s === '15m' ? v.length < 990 && !(O.cerrada && Date.now() - O.cerrada > 4 * 60 * MIN) : S['15m'].length < 990)) break; aviso('Trayendo el resto de su vida…', true); const x = await traer(s); if (yo !== pide) return; if (!x.length) break; S[s] = x; cache = {}; if (modo === 'todo') ver('todo'); else pintar(); }
        aviso('');
      } catch { if (yo === pide && primera) aviso('GeckoTerminal está saturado y no da las velas. Se ve lo que apuntó el bot; vuelve a probar en un minuto'); }
      if (yo === pide) ocupado = false;
    }
    function abrir(o) {
      O = o; S = {}; cache = {}; factor = null; raton = null; clearInterval(reloj); ultima = Date.now();
      if (!D.open) D.showModal(); cabecera(); modo = 'op'; ver('op'); cargar(true);
      if (!o.cerrada) reloj = setInterval(() => { const n = lista().find((x) => x.id === O.id && x.abierta === O.abierta); if (!n) return; const cierra = n.cerrada && !O.cerrada; O = n; cabecera(); pintar(); if (cierra) clearInterval(reloj); if (!ocupado && (cierra || Date.now() - ultima > 25000)) { ultima = Date.now(); cargar(false); } }, 1500);
    }
    let ultima = Date.now();
    const mover = (d) => { const L = lista(), i = L.findIndex((x) => x.id === O.id && x.abierta === O.abierta), n = L[i + d]; if (i >= 0 && n) abrir(n); };

    D.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) { if (e.target === D) D.close(); return; }
      if ('x' in b.dataset) D.close(); else if (b.dataset.n) mover(+b.dataset.n); else if (b.dataset.v) ver(b.dataset.v);
      else if (b.dataset.tf) { // cambia la duración de las velas sin perder el centro; si no caben, acerca
        tf = +b.dataset.tf; modo = ''; const c = (V.a + V.b) / 2, n = (V.b - V.a) / (tf * MIN), max = (cv.clientWidth - 90) / 5, min = 24, medio = (O.abierta + (O.cerrada || Date.now())) / 2;
        const r = Math.max(min, Math.min(max, n)) * tf * MIN / 2, cc = n > max || (tf < 15 && !cabe(c - r, c + r)) ? medio : c; V = { a: cc - r, b: cc + r }; pintar(); }
    });
    D.addEventListener('close', () => { pide++; clearInterval(reloj); });
    D.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') mover(-1); else if (e.key === 'ArrowRight') mover(1); else return; e.preventDefault(); });
    const zoom = (k, x) => { const t = V.a + ((x - G.pl) / G.w) * (V.b - V.a), [a, b] = tramo(), max = (b - a) * 1.3 + 30 * MIN; let n = Math.max(6 * MIN, Math.min(max, (V.b - V.a) * k)); const fr = (t - V.a) / (V.b - V.a); V = { a: t - n * fr, b: t + n * (1 - fr) }; modo = ''; tf = autoTf(n); limita(); pintar(); };
    const limita = () => { const [a, b] = tramo(), n = V.b - V.a, c = (V.a + V.b) / 2, cc = Math.max(a - n * .3, Math.min(b + n * .3, c)); V = { a: cc - n / 2, b: cc + n / 2 }; };
    cv.addEventListener('wheel', (e) => { e.preventDefault(); if (G) zoom(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * .002), e.offsetX); }, { passive: false });
    let ag = null;
    cv.addEventListener('pointerdown', (e) => { ag = { x: e.offsetX, V: { ...V } }; cv.setPointerCapture(e.pointerId); cv.classList.add('mov'); });
    cv.addEventListener('pointermove', (e) => { raton = { x: e.offsetX, y: e.offsetY }; if (ag && G && Math.abs(e.offsetX - ag.x) > 2) { const d = ((ag.x - e.offsetX) / G.w) * (ag.V.b - ag.V.a); V = { a: ag.V.a + d, b: ag.V.b + d }; modo = ''; limita(); } requestAnimationFrame(pintar); });
    cv.addEventListener('pointerup', () => { ag = null; cv.classList.remove('mov'); }); cv.addEventListener('pointercancel', () => { ag = null; cv.classList.remove('mov'); });
    cv.addEventListener('pointerleave', () => { raton = null; requestAnimationFrame(pintar); });
    new ResizeObserver(() => pintar()).observe(cv);
    return { abrir, get abierta() { return D.open; } };
  };
})();
