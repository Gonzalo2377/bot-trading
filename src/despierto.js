// Impide que Windows se suspenda por inactividad mientras el simulador en directo está en marcha.
// No cambia ninguna configuración del sistema: es la misma petición que hace un reproductor de vídeo
// ("no me suspendas ahora"), y se retira sola cuando el simulador se para.
// La pantalla sí puede apagarse. Cerrar la tapa del portátil o elegir "Suspender" sigue suspendiendo.

import { spawn } from 'node:child_process';

export function keepAwake() {
  if (process.platform !== 'win32') return null;
  const script = `
Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[W.P]::SetThreadExecutionState([uint32]"0x80000001") | Out-Null
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 30 }
`;
  // Si el simulador se cierra de golpe, este proceso lo nota en menos de 30 s y termina (y Windows retira la petición)
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  const stop = () => {
    try {
      child.kill();
    } catch {}
  };
  process.on('exit', stop);
  return child;
}
