import { Component, inject, signal } from '@angular/core';
import { Api, ApiError } from '../core/api';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ConfirmService } from '../ui/confirm';
import { PageHeader } from '../ui/page-header';
import { ErrorState } from '../ui/states';
import { ToastService } from '../ui/toasts';
import type { FinanceSetting } from './payments-model';

/**
 * Quem regista as liquidações de cada entidade (11.3): as origens (Vendas, Compras, RH) ou as Finanças. Com as Finanças,
 * as origens deixam de aceitar recebimentos e pagamentos registados directamente.
 */
@Component({
  selector: 'app-finance-settings',
  imports: [PageHeader, DataTable, CellDef, ErrorState],
  template: `
    <app-page-header
      title="Liquidações por entidade"
      subtitle="Com as liquidações nas Finanças, os recebimentos de clientes e os pagamentos a fornecedores e de salários registam-se só em Pagamentos e recebimentos."
    />
    @if (loadError()) {
      <app-error-state [error]="loadError()" (retry)="load()" />
    } @else {
      <app-data-table
        label="Liquidações por entidade"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [limit]="200"
        emptyText="Sem entidades."
      >
        <ng-template appCell="mode" let-row>
          <span
            class="badge"
            [class]="
              row.settlementInFinance
                ? 'bg-success-soft text-success-text'
                : 'bg-surface-2 text-muted'
            "
            data-testid="fs-mode"
            >{{ row.settlementInFinance ? 'Nas Finanças' : 'Nas origens' }}</span
          >
        </ng-template>
        <ng-template appCell="actions" let-row>
          @if (row.canManage) {
            <button
              type="button"
              class="link"
              data-testid="fs-toggle"
              [attr.aria-label]="
                (row.settlementInFinance ? 'Voltar às origens: ' : 'Passar para as Finanças: ') +
                row.legalEntity.code
              "
              (click)="toggle(row)"
            >
              {{ row.settlementInFinance ? 'Voltar às origens' : 'Passar para as Finanças' }}
            </button>
          }
        </ng-template>
      </app-data-table>
    }
  `,
})
export class FinanceSettings {
  private readonly api = inject(Api);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);
  protected readonly rows = signal<FinanceSetting[]>([]);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly columns: Column<FinanceSetting>[] = [
    { key: 'code', label: 'Entidade', required: true, value: (r) => r.legalEntity.code },
    { key: 'name', label: 'Nome', hideOnMobile: true, value: (r) => r.legalEntity.name },
    {
      key: 'mode',
      label: 'Liquidações',
      value: (r) => (r.settlementInFinance ? 'Nas Finanças' : 'Nas origens'),
    },
    { key: 'actions', label: 'Acções', required: true },
  ];

  constructor() {
    void this.load();
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.rows.set(await this.api.get<FinanceSetting[]>('finance/settings'));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected async toggle(r: FinanceSetting) {
    const to = !r.settlementInFinance;
    const ok = await this.confirm.ask({
      title: to ? 'Passar as liquidações para as Finanças' : 'Voltar a liquidar nas origens',
      message: to
        ? `Na entidade ${r.legalEntity.code}, as Vendas, as Compras e o RH deixam de aceitar recebimentos e pagamentos registados directamente: passam a ser feitos em Pagamentos e recebimentos.`
        : `Na entidade ${r.legalEntity.code}, os recebimentos e pagamentos voltam a poder ser registados nas Vendas, Compras e RH (fora da tesouraria das Finanças).`,
      confirmLabel: to ? 'Passar para as Finanças' : 'Voltar às origens',
    });
    if (!ok) return;
    try {
      await this.api.put(`finance/settings/${r.legalEntity.id}`, {
        expectedVersion: r.version,
        settlementInFinance: to,
      });
      this.toasts.show('Definição guardada.');
    } catch (e) {
      this.toasts.show(ApiError.from(e).message, 'error');
    }
    await this.load();
  }
}
