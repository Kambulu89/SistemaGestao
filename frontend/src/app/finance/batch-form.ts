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
import { BATCH_METHOD, type BatchOptions, type PaymentBatch } from './batches-model';

/** Novo lote de pagamento em rascunho: conta de onde se paga, meio, data e referência da ordem ao banco. */
@Component({
  selector: 'app-finance-batch-form',
  imports: [FormsModule, EntityFormPage, FormSection, FormField, FieldControl],
  template: `
    <app-entity-form-page
      title="Novo lote de pagamento"
      subtitle="Fica em rascunho: junte os títulos a pagar e submeta; outra pessoa aprova e outra executa."
      formId="finance-batch-form"
      [loading]="!opts()"
      [loadError]="loadError()"
      [saveError]="action.error()"
      [busy]="action.busy()"
      [dirty]="hasUnsavedChanges()"
      saveLabel="Criar rascunho"
      (save)="save()"
      (cancelled)="cancel()"
      (retry)="load()"
    >
      <app-form-section title="Dados">
        <app-field label="Entidade" [required]="true">
          <select
            appControl
            class="input"
            name="le"
            data-testid="bf-le"
            [(ngModel)]="f.legalEntityId"
            (ngModelChange)="le.set($event); f.accountId = ''"
          >
            <option value="">—</option>
            @for (e of opts()?.legalEntities ?? []; track e.id) {
              <option [value]="e.id">{{ e.code }} — {{ e.name }}</option>
            }
          </select>
        </app-field>
        <app-field label="Conta" [required]="true" [error]="action.field('accountId')">
          <select
            appControl
            class="input"
            name="account"
            data-testid="bf-account"
            [(ngModel)]="f.accountId"
          >
            <option value="">—</option>
            @for (a of accounts(); track a.id) {
              <option [value]="a.id">
                {{ a.code }} — {{ a.name }} · {{ money(a.balance, a.currency) }}
              </option>
            }
          </select>
        </app-field>
        <app-field
          label="Meio"
          [required]="true"
          hint="Numerário só numa caixa; as facturas de compras não se pagam em numerário por lote."
          [error]="action.field('method')"
        >
          <select
            appControl
            class="input"
            name="method"
            data-testid="bf-method"
            [(ngModel)]="f.method"
          >
            @for (m of methods; track m[0]) {
              <option [value]="m[0]">{{ m[1] }}</option>
            }
          </select>
        </app-field>
        <app-field label="Data prevista" [required]="true" [error]="action.field('valueDate')">
          <input appControl class="input" type="date" name="date" [(ngModel)]="f.valueDate" />
        </app-field>
        <app-field
          label="Referência"
          [required]="true"
          hint="Da ordem ao banco ou do lote interno."
          [error]="action.field('reference')"
        >
          <input
            appControl
            class="input"
            name="reference"
            maxlength="60"
            data-testid="bf-reference"
            [(ngModel)]="f.reference"
          />
        </app-field>
        <app-field label="Descrição" [error]="action.field('description')">
          <input
            appControl
            class="input"
            name="description"
            maxlength="200"
            [(ngModel)]="f.description"
          />
        </app-field>
      </app-form-section>
    </app-entity-form-page>
  `,
})
export class FinanceBatchForm implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  protected readonly opts = signal<BatchOptions | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly action = new Action();
  protected readonly money = money;
  protected readonly methods = Object.entries(BATCH_METHOD);
  protected readonly le = signal('');
  private readonly key = `ui-${crypto.randomUUID()}`;
  protected f = {
    legalEntityId: '',
    accountId: '',
    method: 'TRANSFER',
    valueDate: new Date().toISOString().slice(0, 10),
    reference: '',
    description: '',
  };
  private initial = snapshot(this.f);
  protected readonly accounts = computed(() =>
    (this.opts()?.accounts ?? []).filter((a) => a.legalEntityId === this.le()),
  );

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
      const o = await this.api.get<BatchOptions>('finance/batches/options');
      if (o.legalEntities.length === 1) {
        this.f.legalEntityId = o.legalEntities[0].id;
        this.le.set(this.f.legalEntityId);
      }
      this.initial = snapshot(this.f);
      this.opts.set(o);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async save() {
    const f = this.f;
    const r = await this.action.run(() =>
      this.api.post<PaymentBatch>('finance/batches', {
        requestKey: this.key,
        accountId: f.accountId,
        method: f.method,
        valueDate: f.valueDate,
        reference: f.reference.trim(),
        description: f.description.trim() || null,
      }),
    );
    if (!r) return;
    this.initial = snapshot(this.f);
    this.toasts.show('Rascunho criado: junte os títulos a pagar.');
    await this.router.navigate(['/financas/lotes', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/lotes']);
  }
}
