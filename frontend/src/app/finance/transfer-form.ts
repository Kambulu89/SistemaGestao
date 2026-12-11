import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { type HasUnsavedChanges, snapshot, warnOnUnload } from '../core/unsaved';
import { FieldControl, FormField, FormSection } from '../ui/form-field';
import { Action } from '../ui/load';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import type { FinancialAccount, TreasuryTransaction } from './treasury-model';

/**
 * Transferência entre duas contas da mesma entidade: saída e entrada pendentes, confirmadas juntas por outra pessoa.
 * Em moedas diferentes indica-se também o montante recebido (a diferença de câmbio vai para a contabilidade).
 */
@Component({
  selector: 'app-finance-transfer-form',
  imports: [FormsModule, EntityFormPage, FormSection, FormField, FieldControl],
  template: `
    <app-entity-form-page
      title="Transferência entre contas"
      subtitle="As duas pernas ficam por confirmar e são confirmadas juntas por outra pessoa."
      formId="finance-transfer-form"
      [loading]="!loaded()"
      [loadError]="loadError()"
      [saveError]="action.error()"
      [busy]="action.busy()"
      [dirty]="hasUnsavedChanges()"
      saveLabel="Registar"
      (save)="save()"
      (cancelled)="cancel()"
      (retry)="load()"
    >
      <app-form-section title="Transferência">
        <app-field label="De" [required]="true" [error]="action.field('fromAccountId')">
          <select
            appControl
            class="input"
            name="from"
            data-testid="tf-from"
            [(ngModel)]="f.fromAccountId"
            (ngModelChange)="from.set($event)"
          >
            <option value="">—</option>
            @for (a of accounts(); track a.id) {
              <option [value]="a.id">
                {{ a.code }} — {{ a.name }} · {{ money(a.balance, a.currency) }}
              </option>
            }
          </select>
        </app-field>
        <app-field label="Para" [required]="true" [error]="action.field('toAccountId')">
          <select
            appControl
            class="input"
            name="to"
            data-testid="tf-to"
            [(ngModel)]="f.toAccountId"
            (ngModelChange)="to.set($event)"
          >
            <option value="">—</option>
            @for (a of targets(); track a.id) {
              <option [value]="a.id">{{ a.code }} — {{ a.name }} ({{ a.currency }})</option>
            }
          </select>
        </app-field>
        <app-field
          label="Montante enviado"
          [required]="true"
          [hint]="fromAccount() ? 'Em ' + fromAccount()!.currency : null"
          [error]="action.field('amount')"
        >
          <input
            appControl
            class="input w-40"
            inputmode="decimal"
            name="amount"
            data-testid="tf-amount"
            [(ngModel)]="f.amount"
          />
        </app-field>
        @if (crossCurrency()) {
          <app-field
            label="Montante recebido"
            [required]="true"
            [hint]="'Em ' + toAccount()!.currency"
            [error]="action.field('amountIn')"
          >
            <input
              appControl
              class="input w-40"
              inputmode="decimal"
              name="amountIn"
              data-testid="tf-amount-in"
              [(ngModel)]="f.amountIn"
            />
          </app-field>
        }
        <app-field label="Data-valor" [required]="true" [error]="action.field('valueDate')">
          <input appControl class="input" type="date" name="date" [(ngModel)]="f.valueDate" />
        </app-field>
        <app-field label="Referência" [error]="action.field('reference')">
          <input
            appControl
            class="input"
            name="reference"
            data-testid="tf-reference"
            [(ngModel)]="f.reference"
          />
        </app-field>
        <app-field label="Descrição" [error]="action.field('description')">
          <input appControl class="input" name="description" [(ngModel)]="f.description" />
        </app-field>
      </app-form-section>
    </app-entity-form-page>
  `,
})
export class FinanceTransferForm implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  protected readonly accounts = signal<FinancialAccount[]>([]);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly action = new Action();
  protected readonly money = money;
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly fromAccount = computed(
    () => this.accounts().find((a) => a.id === this.from()) ?? null,
  );
  protected readonly toAccount = computed(
    () => this.accounts().find((a) => a.id === this.to()) ?? null,
  );
  /** Destinos: as outras contas da mesma entidade. */
  protected readonly targets = computed(() => {
    const f = this.fromAccount();
    return this.accounts().filter(
      (a) => a.id !== f?.id && (!f || a.legalEntity.id === f.legalEntity.id),
    );
  });
  protected readonly crossCurrency = computed(
    () =>
      !!this.fromAccount() &&
      !!this.toAccount() &&
      this.fromAccount()!.currency !== this.toAccount()!.currency,
  );
  private readonly key = `ui-${crypto.randomUUID()}`;
  protected f = {
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    amountIn: '',
    valueDate: new Date().toISOString().slice(0, 10),
    reference: '',
    description: '',
  };
  private initial = snapshot(this.f);

  constructor() {
    warnOnUnload(this);
    void this.load();
  }

  hasUnsavedChanges() {
    return this.loaded() && snapshot(this.f) !== this.initial;
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const list = await this.api.page<FinancialAccount>('finance/accounts', {
        status: 'ACTIVE',
        limit: 200,
      });
      this.accounts.set(list.items);
      this.loaded.set(true);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async save() {
    const f = this.f;
    const nz = (v: string) => (v.trim() === '' ? null : v.trim());
    const r = await this.action.run(() =>
      this.api.post<TreasuryTransaction>('finance/transfers', {
        requestKey: this.key,
        fromAccountId: f.fromAccountId,
        toAccountId: f.toAccountId,
        amount: f.amount.trim().replace(',', '.'),
        amountIn: this.crossCurrency() ? (nz(f.amountIn)?.replace(',', '.') ?? null) : null,
        valueDate: f.valueDate,
        reference: nz(f.reference),
        description: nz(f.description),
      }),
    );
    if (!r) return;
    this.initial = snapshot(this.f);
    this.toasts.show('Transferência registada: falta a confirmação de outra pessoa.');
    await this.router.navigate(['/financas/movimentos', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/movimentos']);
  }
}
