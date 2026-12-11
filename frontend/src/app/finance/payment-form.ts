import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { type HasUnsavedChanges, snapshot, warnOnUnload } from '../core/unsaved';
import { FieldControl, FormField, FormSection } from '../ui/form-field';
import { Action } from '../ui/load';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  type FinancePayment,
  METHOD,
  type OpenTitle,
  partiesOf,
  type PaymentOptions,
  totals,
} from './payments-model';

/**
 * Novo pagamento (a títulos a pagar) ou recebimento (de títulos a receber): conta da entidade, contraparte, títulos e
 * montantes (nunca acima do em aberto). Num recebimento, o excedente pode ficar como adiantamento do cliente. Fica por
 * executar até outra pessoa o executar.
 */
@Component({
  selector: 'app-finance-payment-form',
  imports: [FormsModule, EntityFormPage, FormSection, FormField, FieldControl],
  template: `
    <app-entity-form-page
      [title]="f.direction === 'IN' ? 'Novo recebimento' : 'Novo pagamento'"
      subtitle="Fica por executar: outra pessoa executa, e só então os títulos ficam liquidados e a conta se move."
      formId="finance-payment-form"
      [loading]="!opts()"
      [loadError]="loadError()"
      [saveError]="action.error()"
      [busy]="action.busy()"
      [dirty]="hasUnsavedChanges()"
      saveLabel="Registar"
      (save)="save()"
      (cancelled)="cancel()"
      (retry)="load()"
    >
      <app-form-section title="Dados">
        <app-field label="Tipo" [required]="true" [error]="action.field('direction')">
          <select
            appControl
            class="input"
            name="direction"
            data-testid="pf-direction"
            [(ngModel)]="f.direction"
            (ngModelChange)="reload()"
          >
            <option value="IN">Recebimento (títulos a receber)</option>
            <option value="OUT">Pagamento (títulos a pagar)</option>
          </select>
        </app-field>
        <app-field label="Entidade" [required]="true">
          <select
            appControl
            class="input"
            name="le"
            data-testid="pf-le"
            [(ngModel)]="f.legalEntityId"
            (ngModelChange)="reload()"
          >
            <option value="">—</option>
            @for (e of entities(); track e.id) {
              <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
            }
          </select>
        </app-field>
        <app-field label="Conta" [required]="true" [error]="action.field('accountId')">
          <select
            appControl
            class="input"
            name="account"
            data-testid="pf-account"
            [(ngModel)]="f.accountId"
            (ngModelChange)="account.set($event)"
          >
            <option value="">—</option>
            @for (a of accounts(); track a.id) {
              <option [value]="a.id">
                {{ a.code }} — {{ a.name }} · {{ money(a.balance, a.currency) }}
              </option>
            }
          </select>
        </app-field>
        <app-field label="Meio" [required]="true" [error]="action.field('method')">
          <select
            appControl
            class="input"
            name="method"
            data-testid="pf-method"
            [(ngModel)]="f.method"
          >
            @for (m of methods; track m[0]) {
              <option [value]="m[0]">{{ m[1] }}</option>
            }
          </select>
        </app-field>
        <app-field label="Data" [required]="true" [error]="action.field('valueDate')">
          <input appControl class="input" type="date" name="date" [(ngModel)]="f.valueDate" />
        </app-field>
        <app-field
          label="Referência"
          [required]="f.direction === 'OUT' || f.method !== 'CASH'"
          [error]="action.field('reference')"
        >
          <input
            appControl
            class="input"
            name="reference"
            data-testid="pf-reference"
            [(ngModel)]="f.reference"
          />
        </app-field>
      </app-form-section>

      <section class="card space-y-3" aria-labelledby="pf-titles-title">
        <h2 id="pf-titles-title" class="font-semibold">Títulos</h2>
        @if (action.field('allocations'); as e) {
          <p class="field-error">{{ e }}</p>
        }
        @if (!f.legalEntityId || !f.accountId) {
          <p class="text-sm text-muted">Escolha a entidade e a conta.</p>
        } @else {
          <app-field label="Contraparte" [required]="true">
            <select
              appControl
              class="input"
              name="party"
              data-testid="pf-party"
              [(ngModel)]="f.party"
              (ngModelChange)="party.set($event); alloc = {}"
            >
              <option value="">—</option>
              @for (p of parties(); track p.key) {
                <option [value]="p.key">{{ p.label }} ({{ p.count }})</option>
              }
            </select>
          </app-field>
          @for (t of shown(); track t.id; let i = $index) {
            <app-field
              [label]="
                t.originRef + ' · vence ' + t.dueDate + ' · em aberto ' + money(t.open, t.currency)
              "
              [error]="allocError(t.id)"
            >
              <div class="flex flex-wrap items-center gap-2">
                <input
                  appControl
                  class="input w-40"
                  inputmode="decimal"
                  [name]="'a' + i"
                  [attr.data-testid]="'pf-alloc-' + t.originRef"
                  [(ngModel)]="alloc[t.id]"
                />
                <button type="button" class="link text-sm" (click)="alloc[t.id] = t.open">
                  Tudo
                </button>
              </div>
            </app-field>
          } @empty {
            @if (f.party) {
              <p class="text-sm text-muted">Sem títulos em aberto nesta moeda.</p>
            }
          }
        }
      </section>

      <app-form-section title="Montante">
        @if (f.direction === 'IN') {
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="adv"
              data-testid="pf-advance"
              [(ngModel)]="f.acceptAdvance"
            />
            Receber mais do que o afectado (o excedente fica como adiantamento do cliente)
          </label>
        }
        <app-field
          label="Montante"
          [required]="true"
          [hint]="
            f.acceptAdvance && f.direction === 'IN' ? 'Total recebido.' : 'Igual ao afectado.'
          "
          [error]="action.field('amount')"
        >
          <input
            appControl
            class="input w-40"
            inputmode="decimal"
            name="amount"
            data-testid="pf-amount"
            [disabled]="!(f.acceptAdvance && f.direction === 'IN')"
            [ngModel]="
              f.acceptAdvance && f.direction === 'IN' ? f.amount : (sums()?.allocated ?? '')
            "
            (ngModelChange)="f.amount = $event"
          />
        </app-field>
        <p class="text-sm" data-testid="pf-summary">
          Afectado: {{ sums() ? money(sums()!.allocated) : '—' }}
          @if (f.acceptAdvance && f.direction === 'IN' && sums()) {
            · adiantamento: {{ money(sums()!.rest) }}
          }
        </p>
      </app-form-section>
    </app-entity-form-page>
  `,
})
export class FinancePaymentForm implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);
  protected readonly opts = signal<PaymentOptions | null>(null);
  protected readonly titles = signal<OpenTitle[]>([]);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly action = new Action();
  protected readonly money = money;
  protected readonly methods = Object.entries(METHOD);
  protected readonly account = signal('');
  protected readonly party = signal('');
  private readonly le = signal('');
  private readonly key = `ui-${crypto.randomUUID()}`;
  protected f = {
    direction: 'IN' as 'IN' | 'OUT',
    legalEntityId: '',
    accountId: '',
    method: 'TRANSFER',
    valueDate: new Date().toISOString().slice(0, 10),
    reference: '',
    party: '',
    acceptAdvance: false,
    amount: '',
  };
  protected alloc: Record<string, string> = {};
  private initial = snapshot(this.f);
  protected readonly entities = computed(() =>
    (this.opts()?.legalEntities ?? []).filter((e) => e.canRegister),
  );
  protected readonly accounts = computed(() =>
    (this.opts()?.accounts ?? []).filter((a) => a.legalEntityId === this.le()),
  );
  private readonly currency = computed(
    () => this.accounts().find((a) => a.id === this.account())?.currency ?? null,
  );
  /** Títulos na moeda da conta. */
  private readonly inCurrency = computed(() =>
    this.titles().filter((t) => t.currency === this.currency()),
  );
  protected readonly parties = computed(() => partiesOf(this.inCurrency()));
  protected readonly shown = computed(() =>
    this.inCurrency().filter((t) => t.partyKey === this.party()),
  );

  constructor() {
    warnOnUnload(this);
    void this.load();
  }

  hasUnsavedChanges() {
    return !!this.opts() && snapshot(this.f) !== this.initial;
  }

  protected sums() {
    return totals(
      this.shown().map((t) => this.alloc[t.id] ?? ''),
      this.f.acceptAdvance && this.f.direction === 'IN' ? this.f.amount || '0' : '0',
    );
  }

  protected allocError(titleId: string) {
    const n = this.shown()
      .filter((t) => (this.alloc[t.id] ?? '').trim())
      .findIndex((t) => t.id === titleId);
    return n >= 0 ? this.action.field(`allocations.${n}.amount`) : null;
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const o = await this.api.get<PaymentOptions>('finance/payments/options');
      const d = this.route.snapshot.queryParamMap.get('direction');
      if (d === 'OUT' || d === 'IN') this.f.direction = d;
      const mine = o.legalEntities.filter((e) => e.canRegister);
      if (mine.length === 1) this.f.legalEntityId = mine[0].id;
      this.initial = snapshot(this.f);
      this.opts.set(o);
      await this.reload();
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async reload() {
    this.le.set(this.f.legalEntityId);
    this.f.party = '';
    this.party.set('');
    this.alloc = {};
    this.titles.set([]);
    if (!this.f.legalEntityId) return;
    this.titles.set(
      await this.api
        .get<OpenTitle[]>('finance/payments/open-titles', {
          legalEntityId: this.f.legalEntityId,
          direction: this.f.direction,
        })
        .catch(() => []),
    );
  }

  protected async save() {
    const f = this.f;
    const allocations = this.shown()
      .filter(
        (t) => (this.alloc[t.id] ?? '').trim() && !/^0+([.,]0*)?$/.test(this.alloc[t.id].trim()),
      )
      .map((t) => ({ titleId: t.id, amount: this.alloc[t.id].trim().replace(',', '.') }));
    const advance = f.acceptAdvance && f.direction === 'IN';
    const r = await this.action.run(() =>
      this.api.post<FinancePayment>('finance/payments', {
        requestKey: this.key,
        accountId: f.accountId,
        direction: f.direction,
        method: f.method,
        valueDate: f.valueDate,
        reference: f.reference.trim() || null,
        amount: (advance ? f.amount : (this.sums()?.allocated ?? '')).trim().replace(',', '.'),
        acceptAdvance: advance,
        allocations,
      }),
    );
    if (!r) return;
    this.initial = snapshot(this.f);
    this.toasts.show('Registado: falta a execução por outra pessoa.');
    await this.router.navigate(['/financas/pagamentos', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/pagamentos']);
  }
}
