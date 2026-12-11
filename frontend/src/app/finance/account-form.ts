import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { type HasUnsavedChanges, snapshot, warnOnUnload } from '../core/unsaved';
import { FieldControl, FormField, FormSection } from '../ui/form-field';
import { Action } from '../ui/load';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import type { FinancialAccount, TreasuryOptions } from './treasury-model';

/**
 * Nova conta financeira: banco (sobre uma conta bancária já aprovada da entidade, na moeda dela) ou caixa (moeda
 * escolhida). O saldo inicial fica como movimento por confirmar por outra pessoa.
 */
@Component({
  selector: 'app-finance-account-form',
  imports: [FormsModule, EntityFormPage, FormSection, FormField, FieldControl],
  template: `
    <app-entity-form-page
      title="Nova conta financeira"
      subtitle="O saldo só muda com movimentos confirmados; o saldo inicial também tem de ser confirmado."
      formId="finance-account-form"
      [loading]="!opts()"
      [loadError]="loadError()"
      [saveError]="action.error()"
      [busy]="action.busy()"
      [dirty]="hasUnsavedChanges()"
      saveLabel="Criar conta"
      (save)="save()"
      (cancelled)="cancel()"
      (retry)="load()"
    >
      <app-form-section title="Conta">
        <app-field label="Tipo" [required]="true" [error]="action.field('kind')">
          <select appControl class="input" name="kind" data-testid="af-kind" [(ngModel)]="f.kind">
            <option value="BANK">Conta bancária</option>
            <option value="CASH">Caixa</option>
          </select>
        </app-field>
        <app-field label="Entidade" [required]="true" [error]="action.field('legalEntityId')">
          <select
            appControl
            class="input"
            name="le"
            data-testid="af-le"
            [(ngModel)]="f.legalEntityId"
            (ngModelChange)="le.set($event)"
          >
            <option value="">—</option>
            @for (e of entities(); track e.id) {
              <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
            }
          </select>
        </app-field>
        <app-field
          label="Código"
          [required]="true"
          hint="Maiúsculas, números e _ (entra nas chaves contabilísticas: account_<código>)."
          [error]="action.field('code')"
        >
          <input
            appControl
            class="input uppercase"
            name="code"
            data-testid="af-code"
            [(ngModel)]="f.code"
          />
        </app-field>
        <app-field label="Nome" [required]="true" [error]="action.field('name')">
          <input appControl class="input" name="name" data-testid="af-name" [(ngModel)]="f.name" />
        </app-field>
        @if (f.kind === 'BANK') {
          <app-field
            label="Conta bancária aprovada"
            [required]="true"
            hint="Só as contas bancárias activas da entidade ainda sem conta financeira."
            [error]="action.field('bankAccountId')"
          >
            <select
              appControl
              class="input"
              name="bank"
              data-testid="af-bank"
              [(ngModel)]="f.bankAccountId"
            >
              <option value="">—</option>
              @for (b of banks(); track b.id) {
                <option [value]="b.id">
                  {{ b.bankName }} {{ b.identifier ?? '' }} ({{ b.currency }})
                </option>
              }
            </select>
          </app-field>
        } @else {
          <app-field label="Moeda" [required]="true" [error]="action.field('currency')">
            <input
              appControl
              class="input w-24 uppercase"
              name="currency"
              maxlength="3"
              data-testid="af-currency"
              [(ngModel)]="f.currency"
            />
          </app-field>
        }
        <app-field label="Filial" [error]="action.field('branchId')">
          <select appControl class="input" name="branch" [(ngModel)]="f.branchId">
            <option value="">—</option>
            @for (b of branches(); track b.id) {
              <option [value]="b.id">{{ b.code }} — {{ b.name }}</option>
            }
          </select>
        </app-field>
        <app-field label="Saldo negativo">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" name="neg" [(ngModel)]="f.allowNegative" />
            Permitir (descoberto autorizado)
          </label>
        </app-field>
      </app-form-section>
      <app-form-section title="Saldo inicial (opcional)">
        <app-field
          label="Saldo inicial"
          hint="Fica por confirmar por outra pessoa."
          [error]="action.field('openingBalance')"
        >
          <input
            appControl
            class="input w-40"
            inputmode="decimal"
            name="opening"
            data-testid="af-opening"
            [(ngModel)]="f.openingBalance"
          />
        </app-field>
        <app-field label="Data do saldo inicial" [error]="action.field('openingDate')">
          <input appControl class="input" type="date" name="odate" [(ngModel)]="f.openingDate" />
        </app-field>
      </app-form-section>
    </app-entity-form-page>
  `,
})
export class FinanceAccountForm implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  protected readonly opts = signal<TreasuryOptions | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly action = new Action();
  protected readonly le = signal('');
  protected readonly entities = computed(() =>
    (this.opts()?.legalEntities ?? []).filter((e) => e.canManage),
  );
  protected readonly banks = computed(() =>
    (this.opts()?.bankAccounts ?? []).filter((b) => b.legalEntityId === this.le()),
  );
  protected readonly branches = computed(() =>
    (this.opts()?.branches ?? []).filter((b) => b.legalEntityId === this.le()),
  );
  protected f = {
    kind: 'BANK' as 'BANK' | 'CASH',
    legalEntityId: '',
    code: '',
    name: '',
    bankAccountId: '',
    currency: '',
    branchId: '',
    allowNegative: false,
    openingBalance: '',
    openingDate: new Date().toISOString().slice(0, 10),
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
      const o = await this.api.get<TreasuryOptions>('finance/options');
      const mine = o.legalEntities.filter((e) => e.canManage);
      if (mine.length === 1) {
        this.f.legalEntityId = mine[0].id;
        this.f.currency = mine[0].functionalCurrency;
        this.le.set(mine[0].id);
      }
      this.initial = snapshot(this.f);
      this.opts.set(o);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async save() {
    const f = this.f;
    const nz = (v: string) => (v.trim() === '' ? null : v.trim());
    const r = await this.action.run(() =>
      this.api.post<FinancialAccount>('finance/accounts', {
        kind: f.kind,
        legalEntityId: f.legalEntityId,
        code: f.code.trim().toUpperCase(),
        name: f.name,
        bankAccountId: f.kind === 'BANK' ? nz(f.bankAccountId) : null,
        currency: f.kind === 'CASH' ? f.currency.trim().toUpperCase() : null,
        branchId: nz(f.branchId),
        allowNegative: f.allowNegative,
        openingBalance: nz(f.openingBalance)?.replace(',', '.') ?? null,
        openingDate: nz(f.openingBalance) ? f.openingDate : null,
      }),
    );
    if (!r) return;
    this.initial = snapshot(this.f);
    this.toasts.show(
      f.openingBalance.trim()
        ? 'Conta criada: o saldo inicial espera a confirmação de outra pessoa.'
        : 'Conta criada.',
    );
    await this.router.navigate(['/financas/contas', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/contas']);
  }
}
