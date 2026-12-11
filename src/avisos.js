// Avisos en el móvil con ntfy (https://ntfy.sh), gratis y sin cuenta. Se activan creando en GitHub el secreto AVISOS_TEMA
// con el nombre del "tema" al que está suscrita la app del móvil. Sin ese secreto, esto no hace nada.
// nube/avisos.json guarda hasta qué momento se ha avisado ya, para no repetir.
import fs from 'node:fs/promises';

const TITULO = (e) => (/^Compra /.test(e.text) ? '🟢 El bot compra' : /^Venta en corto/.test(e.text) ? '🔻 El bot vende en corto' : e.kind === 'good' ? '✅ Operación ganada' : /Interruptor/.test(e.text) ? '🛑 El bot se ha parado' : /Límite de pérdida diaria/.test(e.text) ? '⏸️ Descanso hasta mañana' : '❌ Operación perdida');

export async function avisar({ events, now, file, tema = process.env.AVISOS_TEMA, url = process.env.AVISOS_URL || 'https://ntfy.sh' }) {
  if (!tema) return;
  tema = tema.trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(tema)) return console.log('Avisos: el secreto AVISOS_TEMA solo puede llevar letras, números y guiones (de 6 a 64).');
  const manda = async (title, message) => {
    const r = await fetch(url, { method: 'POST', body: JSON.stringify({ topic: tema, title, message }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('ntfy responde ' + r.status);
  };
  const guarda = (hasta) => fs.writeFile(file, JSON.stringify({ hasta }) + '\n');
  try {
    let hasta = null;
    try { hasta = JSON.parse(await fs.readFile(file, 'utf8')).hasta; } catch {}
    if (hasta == null) {
      await manda('🔔 Avisos activados', 'El bot te avisará cuando compre, venda o se pare. Todo con dinero ficticio.');
      return await guarda(now - 1); // los eventos llevan la hora en que EMPIEZA su vela: la próxima empieza justo en `now`
    }
    const nuevos = events.filter((e) => e.t > hasta && ['buy', 'good', 'bad'].includes(e.kind)).reverse(); // del más antiguo al más nuevo
    if (!nuevos.length) return;
    const texto = (e) => e.text.replace(/([A-Z0-9]+)USDT/g, '$1').replace(/ · cerebro prevé.*$/, '');
    if (nuevos.length > 5) { await manda(`El bot ha hecho ${nuevos.length} cosas`, nuevos.slice(-12).map(texto).join('\n')); await guarda(nuevos.at(-1).t); }
    else for (const t of [...new Set(nuevos.map((e) => e.t))]) { for (const e of nuevos.filter((x) => x.t === t)) await manda(TITULO(e), texto(e)); await guarda(t); }
    console.log(`Avisos enviados: ${nuevos.length}`);
  } catch (e) {
    console.log(`Avisos: no se pudieron enviar (${e.message}). Se reintenta en la próxima pasada.`);
  }
}
