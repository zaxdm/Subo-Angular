import { Service, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { Api } from './api';
import { ApiError, BusRoute, Session, messageOf } from './models';
import { load, save } from './storage';
import { Ui } from './ui';

/**
 * Dónde se guardan en este navegador las últimas líneas que llegaron: con
 * pocos datos o sin señal, el mapa las enseña igual.
 */
const LINES_KEY = 'lines_cache';

/** El código de quien invitó a este navegador (enlace `/invita/…`), hasta que se entre con una cuenta. */
const INVITE_KEY = 'invite_code';

/**
 * Guarda el código de un enlace de invitación, si la dirección trae uno: `/invita/<código>`
 * (el que se comparte; con la app instalada lo abre la app) o `/?invita=<código>`.
 */
function keepInviteCode(): void {
  const code =
    /^\/invita\/([^/?#]+)/.exec(location.pathname)?.[1] ?? new URLSearchParams(location.search).get('invita');
  if (code !== null && /^[A-Za-z0-9-]{4,16}$/.test(code.trim())) save(INVITE_KEY, code.trim().toUpperCase());
}

function cachedLines(): BusRoute[] {
  try {
    const lines: unknown = JSON.parse(load(LINES_KEY) ?? '[]');
    return Array.isArray(lines) ? (lines as BusRoute[]) : [];
  } catch {
    return [];
  }
}

/**
 * Lo que comparten todas las pantallas: quién entró, las líneas publicadas y
 * el catálogo del panel.
 *
 * Cualquiera entra directo a la web de los pasajeros: el mapa con las líneas
 * y las páginas de información. Con una cuenta de administrador se pasa al
 * panel: el catálogo, el editor de una ruta o el buzón.
 */
@Service()
export class Store {
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly router = inject(Router);

  /** Quién entró; `null` sin sesión. */
  readonly session = signal<Session | null>(null);
  readonly isAdmin = computed(() => this.session()?.isAdmin ?? false);

  // --- La web de los pasajeros ---

  /** Las líneas publicadas, las que ve todo el mundo. */
  readonly lines = signal<BusRoute[]>([]);
  readonly loadingLines = signal(true);
  readonly linesError = signal<string | null>(null);

  /** La ventana de acceso está abierta sobre la página. */
  readonly loginOpen = signal(false);

  /** La línea que alguien quiso abrir sin sesión: se abre al entrar. */
  readonly wantedLine = signal<string | null>(null);

  // --- El panel de administración ---

  /** El catálogo completo, con las rutas pendientes y ocultas. */
  readonly routes = signal<BusRoute[]>([]);

  /** El catálogo del panel está llegando: el panel ya se enseña mientras tanto. */
  readonly loadingRoutes = signal(false);

  /** La ruta abierta en el editor; `null` si se ve el catálogo. */
  readonly editing = signal<BusRoute | null>(null);

  /**
   * Antes de enseñar nada se mira si este navegador ya tenía una sesión: así
   * quien recarga la página sigue donde estaba.
   */
  async start(): Promise<void> {
    keepInviteCode();
    const session = await this.api.restore();
    if (this.api.isSignedIn) this.session.set(session);
    if (session !== null && this.api.isSignedIn) void this.claimInvite(session);
    // El panel se enseña ya y el catálogo, que es lo que más pesa, llega detrás:
    // las demás secciones del panel no lo necesitan.
    if (session?.isAdmin) void this.loadAdminRoutes();
    // El administrador carga las líneas al salir del panel a la web.
    else void this.loadLines();
  }

  /** Pide el catálogo completo del panel. */
  async loadAdminRoutes(): Promise<void> {
    this.loadingRoutes.set(true);
    try {
      this.routes.set(await this.api.routes());
    } catch (error) {
      this.onError(error);
    } finally {
      this.loadingRoutes.set(false);
    }
  }

  async loadLines(): Promise<void> {
    this.loadingLines.set(true);
    this.linesError.set(null);
    // Las guardadas se ven ya; las del servidor las reemplazan al llegar.
    if (this.lines().length === 0) this.lines.set(cachedLines());
    try {
      const lines = await this.api.publicRoutes();
      this.lines.set(lines);
      save(LINES_KEY, JSON.stringify(lines));
    } catch (error) {
      if (this.lines().length > 0) this.ui.notify('Sin conexión: ves las rutas guardadas en este navegador.', 'plain');
      else this.linesError.set(messageOf(error, 'No se pudieron cargar las líneas.'));
    } finally {
      this.loadingLines.set(false);
    }
  }

  /**
   * Se entró desde la ventana de acceso. Al pasajero se le dan las líneas ya
   * cargadas; el catálogo del administrador se pide después, con el panel ya abierto.
   */
  signedIn(session: Session, routes: BusRoute[]): void {
    const wanted = this.wantedLine();
    this.session.set(session);
    this.loginOpen.set(false);
    this.wantedLine.set(null);
    if (session.isAdmin) {
      void this.router.navigate(['/panel']);
      this.ui.notify('Sesión iniciada.');
      void this.loadAdminRoutes();
      return;
    }
    void this.claimInvite(session);
    this.lines.set(routes);
    this.loadingLines.set(false);
    this.linesError.set(null);
    // Vuelve a donde estaba, con la línea que quería ver ya abierta.
    if (wanted !== null) void this.router.navigate(['/ruta', wanted]);
  }

  /**
   * Quien llegó por el enlace de un amigo y entra con su cuenta: se apunta el código
   * y los dos ganan una semana de Premium. Si no vale (cuenta vieja, código propio…),
   * se olvida sin molestar.
   */
  private async claimInvite(session: Session): Promise<void> {
    const code = load(INVITE_KEY);
    if (code === null || session.isAdmin) return;
    save(INVITE_KEY, null);
    try {
      await this.api.claimReferral(code);
      this.session.set(await this.api.me(session));
      this.ui.notify('¡Tú y tu amigo ganaron una semana de Subo Premium!');
    } catch {
      // Nada que decir: el código sigue sirviendo escrito a mano en Mi perfil.
    }
  }

  signOut(): void {
    this.api.signOut();
    this.session.set(null);
    this.routes.set([]);
    this.editing.set(null);
    this.wantedLine.set(null);
    void this.router.navigate(['/']);
    // Lo que cambió el administrador ya se ve en el mapa.
    void this.loadLines();
  }

  /** Abre el recorrido de una línea (o vuelve a todas con `null`). Abrirlo pide sesión. */
  selectLine(id: string | null): void {
    if (id !== null && this.session() === null) {
      this.wantedLine.set(id);
      this.loginOpen.set(true);
      return;
    }
    void this.router.navigate(id === null ? ['/mapa'] : ['/ruta', id]);
  }

  /** El acceso es una ventana sobre la página: al cerrarla se sigue donde se estaba. */
  openLogin(): void {
    this.loginOpen.set(true);
  }

  closeLogin(): void {
    this.loginOpen.set(false);
    // Si cerró sin entrar, se olvida la línea que quería ver.
    this.wantedLine.set(null);
  }

  /** Enseña el fallo y, si la sesión caducó, vuelve a pedir que se entre. */
  onError(error: unknown): void {
    this.ui.notify(messageOf(error, 'Algo falló. Inténtalo de nuevo.'), 'error');
    if (error instanceof ApiError && error.unauthorized) this.signOut();
  }

  /** Vuelve a pedir el catálogo del panel. */
  async refresh(): Promise<void> {
    try {
      this.routes.set(await this.api.routes());
      this.ui.notify('Catálogo actualizado.');
    } catch (error) {
      this.onError(error);
    }
  }

  saved(route: BusRoute): void {
    this.routes.update((routes) => [route, ...routes.filter((other) => other.id !== route.id)]);
    this.editing.set(null);
    this.ui.notify('Ruta guardada. Las publicadas llegan a la app cuando actualice su catálogo.');
  }

  deleted(id: string): void {
    this.routes.update((routes) => routes.filter((route) => route.id !== id));
    this.editing.set(null);
    this.ui.notify('Ruta eliminada.');
  }
}
