import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { Api } from '../../core/api';
import {
  ApiError,
  MAX_IMAGE_BYTES,
  MyPayment,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  PaymentPlan,
  PremiumOffer,
  PremiumPerks,
  formatDate,
  formatDateTime,
  imageTypeOf,
  messageOf,
} from '../../core/models';
import { Store } from '../../core/store';
import { Ui } from '../../core/ui';

/** Cuántos días antes de vencer se avisa (lo mismo que el correo del servidor). */
const REMINDER_DAYS = 3;
const DAY_MS = 86_400_000;

/**
 * Subo Premium en el perfil: si está activo y hasta cuándo (con aviso cuando
 * vence pronto), comprarlo o renovarlo con Mercado Pago o Yape, y el historial
 * de compras con su número de comprobante.
 */
@Component({
  selector: 'app-premium-panel',
  imports: [FormsModule],
  styleUrl: './premium-panel.css',
  templateUrl: './premium-panel.html',
})
export class PremiumPanel implements OnInit {
  protected readonly store = inject(Store);
  private readonly api = inject(Api);
  private readonly ui = inject(Ui);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly offer = signal<PremiumOffer | null>(null);
  /** La semana de prueba y las invitaciones; `null` si el servidor aún no las tiene. */
  protected readonly perks = signal<PremiumPerks | null>(null);
  protected readonly friendCode = signal('');
  protected readonly history = signal<MyPayment[]>([]);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly plan = signal<PaymentPlan | null>(null);
  /** Se abrió el pago con Yape: el QR y subir la captura. */
  protected readonly yapeOpen = signal(false);

  /** La captura del pago elegida, todavía sin enviar, y su vista previa. */
  protected readonly proofFile = signal<File | null>(null);
  protected readonly proofPreview = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly statusLabels = PAYMENT_STATUS_LABELS;
  protected readonly methodLabels = PAYMENT_METHOD_LABELS;
  protected readonly formatDate = formatDate;
  protected readonly formatDateTime = formatDateTime;

  protected readonly until = computed(() => {
    const until = this.store.session()?.premiumUntil ?? null;
    return until !== null && until.getTime() > Date.now() ? until : null;
  });

  /** Días que le quedan de Premium, contando el de hoy; `null` sin Premium. */
  protected readonly daysLeft = computed(() => {
    const until = this.until();
    return until === null ? null : Math.max(1, Math.ceil((until.getTime() - Date.now()) / DAY_MS));
  });

  protected readonly endsSoon = computed(() => (this.daysLeft() ?? Infinity) <= REMINDER_DAYS);

  /** Tiene un Yape esperando que el equipo lo confirme. */
  protected readonly waiting = computed(() => {
    const mine = this.offer()?.mine;
    return mine?.status === 'PENDING' && mine.method === 'YAPE' ? mine : null;
  });

  async ngOnInit(): Promise<void> {
    await this.returnFromMercadoPago();
    await this.load();
  }

  private async load(): Promise<void> {
    void this.loadPerks();
    this.loading.set(true);
    this.error.set(null);
    try {
      const [offer, history] = await Promise.all([this.api.premiumOffer(), this.api.myPayments()]);
      this.offer.set(offer);
      this.history.set(history);
      // Por defecto, el plan más corto.
      if (this.plan() === null) this.plan.set(offer.plans[0] ?? null);
    } catch (error) {
      this.error.set(messageOf(error, 'No se pudo cargar Subo Premium.'));
    } finally {
      this.loading.set(false);
    }
  }

  /**
   * Mercado Pago devuelve a la persona a /perfil con `?pago=ok&payment_id=…`.
   * Se le pregunta al servidor por ese pago (por si el aviso de Mercado Pago
   * aún no llegó) y se pone la sesión al día.
   */
  private async returnFromMercadoPago(): Promise<void> {
    const params = this.route.snapshot.queryParamMap;
    const result = params.get('pago');
    if (result === null) return;
    const paymentId = params.get('payment_id') ?? params.get('collection_id');
    void this.router.navigate([], { queryParams: {}, replaceUrl: true });
    if (result === 'fallo') {
      this.ui.notify('El pago no se completó. No se te cobró nada.', 'error');
      return;
    }
    try {
      const status = paymentId ? await this.api.confirmCheckout(paymentId) : 'unknown';
      await this.refreshSession();
      if (status === 'approved') this.ui.notify('¡Listo! Tu Subo Premium está activo. Te enviamos el comprobante.');
      else this.ui.notify('Tu pago se está procesando. Te avisaremos cuando Mercado Pago lo confirme.');
    } catch (error) {
      this.store.onError(error);
    }
  }

  private async refreshSession(): Promise<void> {
    const session = this.store.session();
    if (session !== null) this.store.session.set(await this.api.me(session));
  }

  private async loadPerks(): Promise<void> {
    // Es un extra: si falla, el resto de Premium se enseña igual.
    this.perks.set(await this.api.premiumPerks().catch(() => null));
  }

  /** El enlace para invitar: quien entra por él y se registra gana una semana, y quien invita también. */
  protected inviteLink(perks: PremiumPerks): string {
    return `${location.origin}/?invita=${encodeURIComponent(perks.referralCode)}`;
  }

  protected async startTrial(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.startTrial();
      await this.refreshSession();
      this.ui.notify('¡Listo! Tienes una semana de Subo Premium gratis.');
      await this.loadPerks();
    } catch (error) {
      this.store.onError(error);
    } finally {
      this.busy.set(false);
    }
  }

  /** Comparte el enlace (en el celular abre WhatsApp y las demás apps) o, si no se puede, lo copia. */
  protected async shareInvite(perks: PremiumPerks): Promise<void> {
    const url = this.inviteLink(perks);
    const text = `Te invito a Subo, la app de los micros de Trujillo. Entra con mi enlace y ganamos una semana de Premium los dos (código ${perks.referralCode}):`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Subo', text, url });
        return;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
      }
    }
    await this.copyInvite(perks);
  }

  protected async copyInvite(perks: PremiumPerks): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.inviteLink(perks));
      this.ui.notify('Enlace copiado. Pégalo en WhatsApp o donde quieras.');
    } catch {
      this.ui.notify(`Tu código es ${perks.referralCode}`, 'plain');
    }
  }

  protected async enterFriendCode(): Promise<void> {
    const code = this.friendCode().trim();
    if (code.length < 4 || this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.claimReferral(code);
      await this.refreshSession();
      this.friendCode.set('');
      this.ui.notify('¡Tú y tu amigo ganaron una semana de Subo Premium!');
      await this.loadPerks();
    } catch (error) {
      this.store.onError(error);
    } finally {
      this.busy.set(false);
    }
  }

  protected choose(plan: PaymentPlan): void {
    this.plan.set(plan);
  }

  protected async payWithMercadoPago(): Promise<void> {
    const plan = this.plan();
    if (plan === null || this.busy()) return;
    // Con el formulario integrado se paga sin salir de Subo.
    if (this.offer()?.mpPublicKey) {
      void this.router.navigate(['/pagar'], { queryParams: { dias: plan.days } });
      return;
    }
    this.busy.set(true);
    try {
      // Se va a la página de pago de Mercado Pago; al terminar vuelve aquí.
      window.location.href = await this.api.checkout(plan.days);
    } catch (error) {
      this.store.onError(error);
      this.busy.set(false);
    }
  }

  protected openYape(): void {
    // Con el formulario integrado, Yape se paga con su código de aprobación, sin captura.
    const plan = this.plan();
    if (this.offer()?.mpPublicKey && plan !== null) {
      void this.router.navigate(['/pagar'], { queryParams: { dias: plan.days, metodo: 'yape' } });
      return;
    }
    this.setProof(null);
    this.yapeOpen.set(true);
  }

  protected closeYape(): void {
    if (this.busy()) return;
    this.setProof(null);
    this.yapeOpen.set(false);
  }

  /** Guarda la captura elegida para enseñarla antes de enviarla. */
  protected pickProof(input: HTMLInputElement): void {
    const file = input.files?.[0];
    input.value = '';
    if (file === undefined) return;
    if (imageTypeOf(file) === null || file.size > MAX_IMAGE_BYTES) {
      this.store.onError(new ApiError('Usa una captura JPG, PNG o WebP de hasta 5 MB.'));
      return;
    }
    this.setProof(file);
  }

  private setProof(file: File | null): void {
    const old = this.proofPreview();
    if (old !== null) URL.revokeObjectURL(old);
    this.proofFile.set(file);
    this.proofPreview.set(file === null ? null : URL.createObjectURL(file));
  }

  protected async sendProof(): Promise<void> {
    const file = this.proofFile();
    const plan = this.plan();
    const contentType = file === null ? null : imageTypeOf(file);
    if (file === null || contentType === null || plan === null || this.busy()) return;
    this.busy.set(true);
    try {
      await this.api.sendPaymentProof(plan.days, file, contentType);
      this.setProof(null);
      this.yapeOpen.set(false);
      this.ui.notify('Recibimos tu comprobante. Te avisamos al confirmarlo.');
      await this.load();
    } catch (error) {
      this.store.onError(error);
    } finally {
      this.busy.set(false);
    }
  }
}
