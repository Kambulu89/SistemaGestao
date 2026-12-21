import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FilterBar, type FilterDef } from '../ui/filter-bar';
import { FieldControl, FormField } from '../ui/form-field';
import { ListState } from '../ui/list-state';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityListPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import { METHOD, type PaymentOptions } from './payments-model';
import { ADVANCE_STATUS, advanceTone, type SupplierAdvance } from './supplier-advances-model';

/**
 * Adiantamentos a fornecedores (11.7c): pagamento sem factura a um fornecedor homologado (registado aqui, executado
 * por outra pessoa nos pagamentos) e o saldo que depois se aplica às facturas desse fornecedor.
 */
@Component({
  selector: 'app-finance-supplier-advances',
  imports: [
    FormsModule,
    RouterLink,
    EntityListPage,
    FilterBar,
    DataTable,
    CellDef,
    Modal,
    FormField,
    FieldControl,
    ErrorAlert,
  ],
  template: `
    <app-entity-list-page
      title="Adiantamentos a fornecedores"
      subtitle="Pagos antes da factura e aplicados depois às facturas do mesmo fornecedor, entidade e moeda."
      feature="finance"
    >
      @if (canRegister()) {
        <button actions type="button" class="btn-primary" data-testid="sa-new" (click)="openNew()">
          Novo adiantamento
        </button>
      }
      <app-filter-bar
        id="sa"
        label="adiantamentos"
        [searchable]="false"
        [state]="list"
        [filters]="filters"
      />
      <app-data-table
        label="Adiantamentos a fornecedores"
        tableId="finance-supplier-advances"
        [columns]="columns"
        [rows]="list.page.value()?.items ?? []"
        [total]="list.page.value()?.total ?? 0"
        [loading]="list.page.loading()"
        [error]="list.page.error()"
        [offset]="list.offset()"
        [limit]="list.limit"
        emptyText="Ainda não há adiantamentos a fornecedores."
        (offsetChange)="list.goTo($event)"
        (retry)="list.reload()"
      >
        <ng-template appCell="supplier" let-row>
          <a
            class="link"
            [routerLink]="['/financas/adiantamentos-fornecedores', row.id]"
            data-testid="sa-link"
            >{{ row.supplier.label }}</a
          >
          <span class="block text-xs text-muted">{{ row.reference ?? '' }} · {{ row.paidOn }}</span>
        </ng-template>
        <ng-template appCell="amount" let-row>
          <span class="tabular-nums">{{ money(row.amount, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="balance" let-row>
          <span class="tabular-nums">{{ money(row.balance, row.currency) }}</span>
        </ng-template>
        <ng-template appCell="status" let-row>
          <span class="badge" [class]="tone(row)">{{ status(row.status) }}</span>
        </ng-template>
      </app-data-table>
    </app-entity-list-page>

    <app-modal
      title="Novo adiantamento a fornecedor"
      [open]="dialog()"
      (closed)="dialog.set(false)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <p class="mb-3 text-sm">
        Fica por executar: outra pessoa executa-o nos pagamentos e só então a conta mexe e o saldo
        nasce.
      </p>
      <div class="space-y-3">
        <app-field label="Conta que paga" [required]="true" [error]="act.field('accountId')">
          <select
            appControl
            class="input"
            name="acc"
            data-testid="sa-account"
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
          label="Fornecedor (homologado)"
          [required]="true"
          [error]="act.field('supplierId')"
        >
          <select
            appControl
            class="input"
            name="sup"
            data-testid="sa-supplier"
            [(ngModel)]="f.supplierId"
          >
            <option value="">—</option>
            @for (s of suppliers(); track s.id) {
              <option [value]="s.id">{{ s.label }}</option>
            }
          </select>
        </app-field>
        <app-field label="Montante" [required]="true" [error]="act.field('amount')">
          <input
            appControl
            class="input w-40"
            inputmode="decimal"
            name="amt"
            data-testid="sa-amount"
            [(ngModel)]="f.amount"
          />
        </app-field>
        <app-field label="Meio" [required]="true" [error]="act.field('method')">
          <select appControl class="input w-48" name="method" [(ngModel)]="f.method">
            @for (m of methods; track m) {
              <option [value]="m">{{ method(m) }}</option>
            }
          </select>
        </app-field>
        <app-field label="Referência" [required]="true" [error]="act.field('reference')">
          <input
            appControl
            class="input"
            name="ref"
            data-testid="sa-reference"
            [(ngModel)]="f.reference"
          />
        </app-field>
        <app-field label="Data-valor" [required]="true" [error]="act.field('valueDate')">
          <input appControl type="date" class="input w-48" name="vd" [(ngModel)]="f.valueDate" />
        </app-field>
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(false)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="sa-ok"
          [disabled]="act.busy()"
          (click)="register()"
        >
          Registar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceSupplierAdvances {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly workspace = inject(Workspace);
  protected readonly money = money;
  protected readonly tone = advanceTone;
  protected readonly status = (s: string) => ADVANCE_STATUS[s] ?? s;
  protected readonly method = (m: string) => METHOD[m] ?? m;
  protected readonly methods = ['TRANSFER', 'CASH', 'CARD', 'CHEQUE', 'OTHER'];
  protected readonly canRegister = computed(() => this.workspace.canAny('finance.payments.manage'));
  protected readonly dialog = signal(false);
  protected readonly act = new Action();
  protected readonly accounts = signal<PaymentOptions['accounts']>([]);
  protected readonly suppliers = signal<{ id: string; label: string }[]>([]);
  protected f = this.empty();
  protected readonly filters: FilterDef[] = [
    {
      key: 'status',
      label: 'Estado',
      options: [
        { value: 'OPEN', label: 'Com saldo' },
        { value: 'REVERSED', label: 'Estornados' },
      ],
    },
  ];
  protected readonly columns: Column<SupplierAdvance>[] = [
    { key: 'supplier', label: 'Fornecedor', required: true, value: (a) => a.supplier.label },
    { key: 'entity', label: 'Entidade', hideOnMobile: true, value: (a) => a.legalEntity.code },
    { key: 'amount', label: 'Pago', align: 'end', hideOnMobile: true, value: (a) => a.amount },
    { key: 'balance', label: 'Saldo', align: 'end', value: (a) => a.balance },
    { key: 'status', label: 'Estado', value: (a) => ADVANCE_STATUS[a.status] },
  ];
  protected readonly list = new ListState<SupplierAdvance>(this.api, {
    url: 'finance/supplier-advances',
    filterKeys: ['status'],
    sortFields: [],
    limit: 25,
  });

  private empty() {
    return {
      accountId: '',
      supplierId: '',
      amount: '',
      method: 'TRANSFER',
      reference: '',
      valueDate: new Date().toISOString().slice(0, 10),
    };
  }

  protected async openNew() {
    this.act.error.set(null);
    this.f = this.empty();
    const [o, s] = await Promise.all([
      this.api.get<PaymentOptions>('finance/payments/options').catch(() => null),
      this.api
        .get<{ suppliers: { id: string; label: string }[] }>('finance/supplier-advances/options')
        .catch(() => null),
    ]);
    const les = new Set((o?.legalEntities ?? []).filter((l) => l.canRegister).map((l) => l.id));
    this.accounts.set((o?.accounts ?? []).filter((a) => les.has(a.legalEntityId)));
    this.suppliers.set(s?.suppliers ?? []);
    this.dialog.set(true);
  }

  protected async register() {
    const r = await this.act.run(() =>
      this.api.post<{ paymentId: string }>('finance/supplier-advances', {
        requestKey: `adiant-${crypto.randomUUID()}`,
        ...this.f,
        amount: this.f.amount.trim().replace(',', '.'),
      }),
    );
    if (!r) return;
    this.dialog.set(false);
    this.toasts.show('Adiantamento registado: falta a execução por outra pessoa.');
    void this.router.navigate(['/financas/pagamentos', r.paymentId]);
  }
}
