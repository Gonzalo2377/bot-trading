// Arranca a la vez el bot Pump (8790) y la rueda de 10 agentes (8791) en la misma ventana.
// El bot del vídeo (grok_bot.js) ya no se arranca: lo sustituye Pump. Su historial sigue en data/grok/.
// No borra nada: cada bot sigue con su saldo y sus monedas guardadas en data/.
// Uso: node src/dos_bots.js   ·   Ctrl+C para los dos.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const BOTS = [
  { nombre: 'pump', archivo: 'pump_bot.js', color: 36, web: 'http://localhost:8790' },
  { nombre: 'rueda', archivo: 'rueda_bot.js', color: 33, web: 'http://localhost:8791' },
];
const hora = () => new Date().toLocaleTimeString('es-ES');
const vivos = new Set();
let parando = false;

function arrancar(b) {
  const hijo = spawn(process.execPath, [path.join(DIR, b.archivo)], { cwd: path.join(DIR, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
  vivos.add(hijo);
  let ocupado = false;
  const escribe = (txt, err) => {
    for (const l of txt.toString().split(/\r?\n/)) {
      if (!l.trim()) continue;
      if (l.includes('EADDRINUSE')) ocupado = true;
      (err ? process.stderr : process.stdout).write(`\x1b[${b.color}m[${b.nombre}]\x1b[0m ${l}\n`);
    }
  };
  hijo.stdout.on('data', (d) => escribe(d));
  hijo.stderr.on('data', (d) => escribe(d, true));
  hijo.on('exit', (code) => setTimeout(() => { // espera un momento: con Ctrl+C los bots se paran justo antes que este programa
    vivos.delete(hijo);
    if (parando) return;
    if (ocupado) return console.log(`\x1b[${b.color}m[${b.nombre}]\x1b[0m ${hora()} Ya está encendido en otra ventana (${b.web}). Páralo allí con Ctrl+C y vuelve a ejecutar esto.`);
    // Si se cae por otra cosa (internet, una página que no responde…), vuelve a arrancar solo
    console.log(`\x1b[${b.color}m[${b.nombre}]\x1b[0m ${hora()} Se ha parado (código ${code}). Lo vuelvo a arrancar en 10 s; no se pierde nada.`);
    setTimeout(() => !parando && arrancar(b), 10000);
  }, 500));
}

// Si un bot ya está encendido en otra ventana, no se arranca otra vez (dos copias se pisarían los datos)
const encendido = async (b) => { try { return (await fetch(b.web + '/estado', { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
console.log('Arrancando los dos bots (dinero ficticio). Para pararlos, Ctrl+C.');
for (const b of BOTS) {
  if (await encendido(b)) { console.log(`\x1b[${b.color}m[${b.nombre}]\x1b[0m Ya está encendido en otra ventana (${b.web}): lo dejo como está. Si quieres tenerlo aquí, páralo allí con Ctrl+C y vuelve a ejecutar esto.`); continue; }
  console.log(`  ${b.nombre}: ${b.web}`); arrancar(b);
}
if (!vivos.size) process.exit(0);

const parar = () => {
  if (parando) return; parando = true;
  console.log('\nParando los dos bots…');
  for (const h of vivos) h.kill();
  setTimeout(() => process.exit(0), 1500);
};
process.on('SIGINT', parar);
process.on('SIGTERM', parar);
