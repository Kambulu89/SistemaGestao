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
  categoriesFor,
  type FinancialAccount,
  type TreasuryOptions,
  type TreasuryTransaction,
} from './treasury-model';

/**
 * Movimento manual (entrada ou saída) numa conta. Fica por confirmar por outra pessoa — excepto na caixa, quando é o
 * operador que a abriu a registar (conta logo, controlado no fecho pela contagem).
 */
@Component({
  selector: 'app-finance-movement-form',
  imports: [FormsModule, EntityFormPage, FormSection, FormField, FieldControl],
  template: `
    <app-entity-form-page
      title="Novo movimento"
      [subtitle]="
        immediate()
          ? 'Na sua sessão de caixa: o movimento conta logo.'
          : 'Fica por confirmar: só conta no saldo depois de outra pessoa o confirmar.'
      "
      formId="finance-movement-form"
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
      <app-form-section title="Movimento">
        <app-field label="Conta" [required]="true" [error]="action.field('accountId')">
          <select
            appControl
            class="input"
            name="account"
            data-testid="mf-account"
            [(ngModel)]="f.accountId"
            (ngModelChange)="pick($event)"
          >
            <option value="">—</option>
            @for (a of accounts(); track a.id) {
              <option [value]="a.id">
                {{ a.code }} — {{ a.name }} · {{ money(a.balance, a.currency) }}
              </option>
            }
          </select>
        </app-field>
        <app-field label="Sentido" [required]="true" [error]="action.field('direction')">
          <select
            appControl
            class="input"
            name="direction"
            data-testid="mf-direction"
            [(ngModel)]="f.direction"
            (ngModelChange)="direction.set($event)"
          >
            <option value="IN">Entrada</option>
            <option value="OUT">Saída</option>
          </select>
        </app-field>
        <app-field label="Categoria" [required]="true" [error]="action.field('categoryId')">
          <select
            appControl
            class="input"
            name="category"
            data-testid="mf-category"
            [(ngModel)]="f.categoryId"
          >
            <option value="">—</option>
            @for (c of categories(); track c.id) {
              <option [value]="c.id">{{ c.code }} — {{ c.name }}</option>
            }
          </select>
        </app-field>
        <app-field
          label="Montante"
          [required]="true"
          [hint]="account() ? 'Moeda da conta: ' + account()!.currency : null"
          [error]="action.field('amount')"
        >
          <input
            appControl
            class="input w-40"
            inputmode="decimal"
            name="amount"
            data-testid="mf-amount"
            [(ngModel)]="f.amount"
          />
        </app-field>
        <app-field label="Data-valor" [required]="true" [error]="action.field('valueDate')">
          <input appControl class="input" type="date" name="date" [(ngModel)]="f.valueDate" />
        </app-field>
        <app-field label="Descrição" [required]="true" [error]="action.field('description')">
          <input
            appControl
            class="input"
            name="description"
            data-testid="mf-description"
            [(ngModel)]="f.description"
          />
        </app-field>
        <app-field label="Referência" [error]="action.field('reference')">
          <input
            appControl
            class="input"
            name="reference"
            data-testid="mf-reference"
            [(ngModel)]="f.reference"
          />
        </app-field>
        <app-field label="Contraparte" [error]="action.field('counterparty')">
          <input appControl class="input" name="counterparty" [(ngModel)]="f.counterparty" />
        </app-field>
      </app-form-section>
    </app-entity-form-page>
  `,
})
export class FinanceMovementForm implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly toasts = inject(ToastService);
  protected readonly opts = signal<TreasuryOptions | null>(null);
  protected readonly accounts = signal<FinancialAccount[]>([]);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly action = new Action();
  protected readonly money = money;
  protected readonly direction = signal<'IN' | 'OUT'>('IN');
  protected readonly account = signal<FinancialAccount | null>(null);
  protected readonly categories = computed(() =>
    categoriesFor(this.opts()?.categories ?? [], this.direction()),
  );
  protected readonly immediate = computed(() => !!this.account()?.can?.moveConfirmed);
  private readonly key = `ui-${crypto.randomUUID()}`;
  protected f = {
    accountId: '',
    direction: 'IN' as 'IN' | 'OUT',
    categoryId: '',
    amount: '',
    valueDate: new Date().toISOString().slice(0, 10),
    description: '',
    reference: '',
    counterparty: '',
  };
  private initial = snapshot(this.f);

  constructor() {
    warnOnUnload(this);
    void this.load();
  }

  hasUnsavedChanges() {
    return !!this.opts() && snapshot(this.f) !== this.initial;
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const [o, list] = await Promise.all([
        this.api.get<TreasuryOptions>('finance/options'),
        this.api.page<FinancialAccount>('finance/accounts', { status: 'ACTIVE', limit: 200 }),
      ]);
      this.accounts.set(list.items);
      const pre = this.route.snapshot.queryParamMap.get('accountId');
      if (pre && list.items.some((a) => a.id === pre)) {
        this.f.accountId = pre;
        await this.pick(pre);
      }
      this.initial = snapshot(this.f);
      this.opts.set(o);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  /** A ficha da conta diz se o registo conta logo (caixa aberta pelo próprio). */
  protected async pick(id: string) {
    this.account.set(
      id ? await this.api.get<FinancialAccount>(`finance/accounts/${id}`).catch(() => null) : null,
    );
  }

  protected async save() {
    const f = this.f;
    const nz = (v: string) => (v.trim() === '' ? null : v.trim());
    const r = await this.action.run(() =>
      this.api.post<TreasuryTransaction>('finance/transactions', {
        requestKey: this.key,
        accountId: f.accountId,
        direction: f.direction,
        categoryId: f.categoryId,
        amount: f.amount.trim().replace(',', '.'),
        valueDate: f.valueDate,
        description: f.description,
        reference: nz(f.reference),
        counterparty: nz(f.counterparty),
      }),
    );
    if (!r) return;
    this.initial = snapshot(this.f);
    this.toasts.show(
      r.status === 'CONFIRMED'
        ? 'Movimento registado na caixa.'
        : 'Movimento registado: falta a confirmação de outra pessoa.',
    );
    await this.router.navigate(['/financas/movimentos', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/movimentos']);
  }
}
