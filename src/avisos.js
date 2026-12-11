// Avisos en el móvil con ntfy (https://ntfy.sh), gratis y sin cuenta. Se activan creando en GitHub el secreto AVISOS_TEMA
// con el nombre del "tema" al que está suscrita la app del móvil. Sin ese secreto, esto no hace nada.
// Van con prioridad alta (4): con la normal, Android los retrasa cuando el móvil está en reposo.
// nube/avisos.json guarda hasta qué momento se ha avisado ya, para no repetir, y cuál fue la última prueba.
import fs from 'node:fs/promises';
import { tarjeta, nombre, logoURL, precio, euros } from './tarjeta.js';

const PRUEBA = 5; // para mandar un aviso de prueba, se sube este número
const rato = (ms) => { const h = Math.round(ms / 36e5); return h < 1 ? 'menos de 1 hora' : h === 1 ? '1 hora' : h < 48 ? `${h} horas` : `${Math.round(h / 24)} días`; };
const MOTIVO = { stop: 'Saltó el stop', objetivo: 'Llegó al objetivo', tiempo: 'Se le acabó el tiempo' };
const pct = (x) => (x < 0 ? '−' : '+') + Math.abs(x * 100).toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';

// Un evento del bot -> { titulo, texto, prioridad, d } (d = datos para la imagen)
export function redacta(e) {
  const d = e.d;
  if (d?.op === 'apertura') return {
    titulo: d.side === 'short' ? `🔻 Venta en corto: ${nombre(d.sym)}` : `🟢 Compra: ${nombre(d.sym)}`,
    texto: [`${d.side === 'short' ? 'Apuesta a que baja. ' : ''}${euros(d.coste)} a ${precio(d.entry)}`, d.gana == null ? '' : `🎯 Si sale bien: ${euros(d.gana, true)}`, `🛡️ Si sale mal: ${euros(-d.pierde)}`].filter(Boolean).join('\n'),
    prioridad: 4, d,
  };
  if (d?.op === 'cierre') return {
    titulo: `${d.pnl >= 0 ? '🎉' : '❌'} ${euros(d.pnl, true)} con ${nombre(d.sym)}`,
    texto: `${MOTIVO[d.reason] || 'Operación cerrada'} en ${rato(d.exitTime - d.entryTime)}${d.pnl < 0 && d.reason === 'stop' ? ', dentro del plan' : ''}\n💰 Tienes ${euros(d.capital)} (${pct(d.capital / d.inicio - 1)})`,
    prioridad: 4, d,
  };
  if (/^Interruptor/.test(e.text)) return { titulo: '🛑 El bot se ha parado', texto: 'Ha caído demasiado desde su máximo y no abrirá nada más. Toca revisarlo.', prioridad: 5 };
  if (/^Límite de pérdida diaria/.test(e.text)) return { titulo: '😴 Descanso hasta mañana', texto: 'Hoy ha llegado a su límite de pérdidas y no abre más operaciones.', prioridad: 4 };
  return { titulo: '🤖 El bot', texto: e.text.replace(/([A-Z0-9]+)USDT/g, '$1'), prioridad: 4 };
}

// velasDe: función moneda -> velas de 1 h. copia: archivo donde dejar la última imagen (para poder verla).
export async function avisar({ events, now, file, velasDe, copia, tema = process.env.AVISOS_TEMA, url = process.env.AVISOS_URL || 'https://ntfy.sh' }) {
  if (!tema) return;
  tema = tema.trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(tema)) return console.log('Avisos: el secreto AVISOS_TEMA solo puede llevar letras, números y guiones (de 6 a 64).');
  const q = (s) => '=?UTF-8?B?' + Buffer.from(s).toString('base64') + '?='; // los títulos llevan tildes y emojis
  const manda = async ({ titulo, texto, prioridad = 4, d }) => {
    const icon = d ? logoURL(d.sym) : undefined;
    const foto = d && velasDe ? await tarjeta(d, velasDe(d.sym)) : null;
    let r = null;
    if (foto) {
      if (copia) await fs.writeFile(copia, foto).catch(() => {});
      r = await fetch(`${url}/${tema}`, { method: 'PUT', body: foto, headers: { 'X-Title': q(titulo), 'X-Message': q(texto), 'X-Filename': 'operacion.png', 'X-Icon': icon, 'X-Priority': String(prioridad) }, signal: AbortSignal.timeout(30000) }).catch(() => null);
      if (!r?.ok) console.log('Avisos: la imagen no se pudo mandar, va solo el texto.');
    }
    if (!r?.ok) r = await fetch(url, { method: 'POST', body: JSON.stringify({ topic: tema, title: titulo, message: texto, priority: prioridad, icon }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('ntfy responde ' + r.status);
  };
  let estilo;
  const guarda = (hasta) => fs.writeFile(file, JSON.stringify({ hasta, estilo }) + '\n');
  try {
    let hasta = null;
    try { ({ hasta, estilo } = JSON.parse(await fs.readFile(file, 'utf8'))); } catch {}
    const primera = hasta == null;
    if (primera) hasta = now - 1; // los eventos llevan la hora en que EMPIEZA su vela: la próxima empieza justo en `now`
    if (primera || estilo !== PRUEBA) {
      const ej = events.find((e) => e.d?.op === 'cierre') || events.find((e) => e.d?.op === 'apertura');
      const x = ej && redacta(ej);
      await manda({ titulo: primera ? '🔔 Avisos activados' : '🔔 Aviso de prueba', texto: 'Te avisaré cuando el bot compre, venda o se pare.' + (x ? `\n\nEjemplo, la última operación:\n${x.titulo}` : ''), d: x?.d });
      estilo = PRUEBA;
      await guarda(hasta);
    }
    const nuevos = events.filter((e) => e.t > hasta && ['buy', 'good', 'bad'].includes(e.kind)).reverse(); // del más antiguo al más nuevo
    if (!nuevos.length) return;
    if (nuevos.length > 5) { await manda({ titulo: `🤖 El bot ha hecho ${nuevos.length} cosas`, texto: nuevos.slice(-10).map((e) => redacta(e).titulo).join('\n') }); await guarda(nuevos.at(-1).t); }
    else for (const t of [...new Set(nuevos.map((e) => e.t))]) { for (const e of nuevos.filter((x) => x.t === t)) await manda(redacta(e)); await guarda(t); }
    console.log(`Avisos enviados: ${nuevos.length}`);
  } catch (e) {
    console.log(`Avisos: no se pudieron enviar (${e.message}). Se reintenta en la próxima pasada.`);
  }
}
