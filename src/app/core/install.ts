import { signal } from '@angular/core';

/** El aviso de instalación que Chrome y Edge dan a la página (no está en los tipos de TypeScript). */
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** El aviso guardado: el navegador lo da una sola vez, antes de que se pinte la página. */
const deferred = signal<InstallPrompt | null>(null);

/** Si Subo ya se abre como app instalada (desde el icono de la pantalla de inicio). */
export const runningInstalled = (): boolean =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** iPhone o iPad: ahí no hay botón de instalar, se hace desde Compartir → «Agregar a inicio». */
export const isIos = (): boolean =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Si el navegador deja instalar Subo con un botón. */
export const canInstall = deferred.asReadonly();

/** Abre la ventana del navegador para instalar Subo. Devuelve si se instaló. */
export async function install(): Promise<boolean> {
  const prompt = deferred();
  if (prompt === null) return false;
  deferred.set(null);
  await prompt.prompt();
  return (await prompt.userChoice).outcome === 'accepted';
}

/**
 * Registra el trabajador (que hace que Subo abra sin internet) y guarda el aviso
 * de instalación. Se llama una vez, al arrancar.
 */
export function setUpInstall(): void {
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferred.set(event as InstallPrompt);
  });
  addEventListener('appinstalled', () => deferred.set(null));
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined));
  }
}
