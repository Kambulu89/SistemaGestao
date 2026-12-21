import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { ConfirmService } from '../ui/confirm';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { Action } from '../ui/load';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  ADVANCE_STATUS,
  advanceTone,
  applicable,
  type SupplierAdvance,
} from './supplier-advances-model';

type Invoice = NonNullable<SupplierAdvance['openInvoices']>[number];

/** Adiantamento a fornecedor: saldo, aplicações e facturas em aberto do mesmo fornecedor onde aplicar o saldo. */
@Component({
  selector: 'app-finance-supplier-advance-detail',
  imports: [FormsModule, RouterLink, EntityFormPage, ErrorAlert, AuditHistory],
  template: `
    <app-entity-form-page
      [title]="v() ? 'Adiantamento · ' + v()!.supplier.label : 'Adiantamento a fornecedor'"
      [subtitle]="v() ? v()!.legalEntity.code + ' · ' + v()!.account : ''"
      formId="finance-supplier-advance"
      [loading]="!v()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (v(); as x) {
        <section class="card space-y-3" aria-label="Estado" data-testid="sad-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(x)" data-testid="sad-status">{{
              status(x.status)
            }}</span>
            <a class="link text-sm" [routerLink]="['/financas/pagamentos', x.paymentId]"
              >Ver o pagamento</a
            >
          </div>
          <dl class="grid gap-2 text-sm sm:grid-cols-3">
            <div>
              <dt class="text-muted">Pago em {{ x.paidOn }}</dt>
              <dd class="tabular-nums">{{ money(x.amount, x.currency) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Aplicado</dt>
              <dd class="tabular-nums">{{ money(x.applied, x.currency) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Saldo</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="sad-balance">
                {{ money(x.balance, x.currency) }}
              </dd>
            </div>
          </dl>
          @if (act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="true" />
          }
        </section>

        @if (x.can?.apply && x.openInvoices?.length) {
          <section class="card space-y-2" aria-labelledby="sad-open-title">
            <h2 id="sad-open-title" class="font-semibold">Aplicar a facturas em aberto</h2>
            <ul class="space-y-2 text-sm" data-testid="sad-invoices">
              @for (i of x.openInvoices; track i.titleId) {
                <li class="flex flex-wrap items-center gap-2">
                  <span class="min-w-40"
                    >{{ i.originRef }} · vence {{ i.dueDate }} · em aberto
                    {{ money(i.open, x.currency) }}</span
                  >
                  <label class="sr-only" [attr.for]="'sad-amt-' + i.titleId">Valor a aplicar</label>
                  <input
                    class="input w-32"
                    inputmode="decimal"
                    [id]="'sad-amt-' + i.titleId"
                    [attr.data-testid]="'sad-amount-' + i.originRef"
                    [placeholder]="max(x, i)"
                    [(ngModel)]="amounts[i.titleId]"
                  />
                  <button
                    type="button"
                    class="btn-secondary"
                    [attr.data-testid]="'sad-apply-' + i.originRef"
                    [disabled]="act.busy() || !valid(x, i)"
                    (click)="apply(x, i)"
                  >
                    Aplicar
                  </button>
                </li>
              }
            </ul>
          </section>
        }

        <section class="card space-y-2" aria-labelledby="sad-apps-title">
          <h2 id="sad-apps-title" class="font-semibold">Aplicações</h2>
          @if (x.applications?.length) {
            <ul class="space-y-1 text-sm" data-testid="sad-applications">
              @for (a of x.applications; track $index) {
                <li>
                  {{ a.originRef }} · {{ money(a.amount, x.currency) }} · {{ when(a.at)
                  }}{{ a.by ? ' · ' + a.by : '' }}
                </li>
              }
            </ul>
          } @else {
            <p class="text-sm text-muted">Ainda não foi aplicado a nenhuma factura.</p>
          }
        </section>
        <app-audit-history
          entityType="finance_supplier_advance"
          [entityId]="x.id"
          [refreshKey]="x.version"
        />
      }
    </app-entity-form-page>
  `,
})
export class FinanceSupplierAdvanceDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly v = signal<SupplierAdvance | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = advanceTone;
  protected readonly status = (s: string) => ADVANCE_STATUS[s] ?? s;
  protected amounts: Record<string, string> = {};
  protected readonly max = (x: SupplierAdvance, i: Invoice) => applicable(x.balance, i.open) ?? '';
  protected readonly valid = (x: SupplierAdvance, i: Invoice) =>
    applicable(x.balance, i.open, this.amounts[i.titleId]) !== null;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const x = await this.api.get<SupplierAdvance>(`finance/supplier-advances/${this.id()}`);
      this.v.set(x);
      this.amounts = {};
      this.breadcrumbs.setCurrent(`Adiantamento ${x.supplier.label}`);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async apply(x: SupplierAdvance, i: Invoice) {
    const amount = applicable(x.balance, i.open, this.amounts[i.titleId]);
    if (!amount) return;
    const ok = await this.confirm.ask({
      title: 'Aplicar o adiantamento',
      message: `Aplica ${money(amount, x.currency)} do adiantamento à factura ${i.originRef}? Nas Compras a factura fica paga por esse valor, sem mexer em nenhuma conta. Não se desfaz.`,
      confirmLabel: 'Aplicar',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post<SupplierAdvance>(`finance/supplier-advances/${x.id}/apply`, {
        titleId: i.titleId,
        amount,
        expectedVersion: x.version,
      }),
    );
    if (!r) return;
    this.v.set(r);
    this.amounts = {};
    this.toasts.show(`Aplicado a ${i.originRef}.`);
  }

  protected back() {
    void this.router.navigate(['/financas/adiantamentos-fornecedores']);
  }
}
