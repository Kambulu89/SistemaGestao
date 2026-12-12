import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FilterBar } from '../ui/filter-bar';
import { FieldControl, FormField } from '../ui/form-field';
import { ListState } from '../ui/list-state';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { saveFile } from '../ui/save-file';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  type BankStatement,
  LINE_DIRECTION,
  STATEMENT_STATUS,
  type StatementLine,
  statementTone,
} from './statements-model';

/**
 * Extracto bancário importado: período, saldos que fecham, ficheiro original e movimentos (com pesquisa); anulação do
 * último extracto da conta, com motivo.
 */
@Component({
  selector: 'app-finance-statement-detail',
  imports: [
    FormsModule,
    EntityFormPage,
    DataTable,
    CellDef,
    FilterBar,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="st() ? 'Extracto ' + st()!.periodFrom + ' a ' + st()!.periodTo : 'Extracto bancário'"
      [subtitle]="
        st() ? st()!.legalEntity.code + ' · ' + st()!.account.code + ' — ' + st()!.account.name : ''
      "
      formId="finance-statement-detail"
      [loading]="!st()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (st(); as x) {
        <section class="card space-y-3" aria-label="Estado" data-testid="bsd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(x.status)" data-testid="bsd-status">{{
              status(x.status)
            }}</span>
            @if (x.number) {
              <span class="text-sm text-muted">N.º {{ x.number }}</span>
            }
            @if (x.cancelReason) {
              <span class="text-sm text-muted" data-testid="bsd-reason-text">{{
                x.cancelReason
              }}</span>
            }
          </div>
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Saldo inicial</dt>
              <dd class="tabular-nums" data-testid="bsd-opening">
                {{ money(x.openingBalance, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Créditos</dt>
              <dd class="tabular-nums">{{ money(x.totalCredits, x.currency) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Débitos</dt>
              <dd class="tabular-nums">{{ money(x.totalDebits, x.currency) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Saldo final</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="bsd-closing">
                {{ money(x.closingBalance, x.currency) }}
              </dd>
            </div>
          </dl>
          <p class="text-sm">
            {{ x.linesCount }} {{ x.linesCount === 1 ? 'movimento' : 'movimentos' }} ·
            {{ x.format }} · {{ x.fileName }} · importado por {{ x.createdBy ?? '—' }} em
            {{ when(x.createdAt)
            }}{{
              x.cancelledBy ? ' · anulado por ' + x.cancelledBy + ' em ' + when(x.cancelledAt) : ''
            }}
          </p>
          <p class="break-all text-xs text-muted">SHA-256 {{ x.fileSha256 }}</p>
          @if (dialog() === false && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="true" />
          }
          <div class="flex flex-wrap gap-2">
            <button type="button" class="btn-secondary" data-testid="bsd-file" (click)="download()">
              Descarregar o ficheiro original
            </button>
            @if (x.can?.cancel) {
              <button type="button" class="btn-secondary" data-testid="bsd-cancel" (click)="open()">
                Anular extracto
              </button>
            }
          </div>
        </section>

        <section class="card space-y-2" aria-labelledby="bsd-lines-title">
          <h2 id="bsd-lines-title" class="font-semibold">Movimentos</h2>
          <app-filter-bar
            id="bsd"
            label="movimentos"
            placeholder="Descrição, referência ou contraparte"
            [state]="lines"
            [filters]="[]"
          />
          <app-data-table
            label="Movimentos do extracto"
            tableId="finance-statement-lines"
            [columns]="columns"
            [rows]="lines.page.value()?.items ?? []"
            [total]="lines.page.value()?.total ?? 0"
            [loading]="lines.page.loading()"
            [error]="lines.page.error()"
            [offset]="lines.offset()"
            [limit]="lines.limit"
            emptyText="Sem movimentos."
            (offsetChange)="lines.goTo($event)"
            (retry)="lines.reload()"
          >
            <ng-template appCell="description" let-row>
              {{ row.description }}
              @if (row.counterparty) {
                <span class="block text-xs text-muted">{{ row.counterparty }}</span>
              }
            </ng-template>
            <ng-template appCell="amount" let-row>
              <span
                class="tabular-nums"
                [class.text-danger-text]="row.direction === 'DEBIT'"
                [attr.data-testid]="'bsd-line-' + row.lineNo"
                >{{ row.direction === 'DEBIT' ? '−' : '+'
                }}{{ money(row.amount, x.currency) }}</span
              >
            </ng-template>
          </app-data-table>
        </section>

        <app-audit-history
          entityType="finance_statement"
          [entityId]="x.id"
          [refreshKey]="x.version"
        />
      }
    </app-entity-form-page>

    <app-modal title="Anular extracto" [open]="dialog()" (closed)="dialog.set(false)">
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <p class="mb-2 text-sm">
        As linhas deixam de contar e o ficheiro corrigido pode ser importado de novo. Não se altera
        depois.
      </p>
      <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
        <textarea
          appControl
          class="input min-h-16"
          name="reason"
          data-testid="bsd-reason"
          [(ngModel)]="reason"
        ></textarea>
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(false)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="bsd-ok"
          [disabled]="act.busy()"
          (click)="confirmCancel()"
        >
          Anular
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceStatementDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly st = signal<BankStatement | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal(false);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = statementTone;
  protected readonly status = (s: string) => STATEMENT_STATUS[s] ?? s;
  protected reason = '';
  protected readonly columns: Column<StatementLine>[] = [
    { key: 'lineNo', label: 'N.º', value: (l) => String(l.lineNo) },
    { key: 'bookingDate', label: 'Data' },
    {
      key: 'valueDate',
      label: 'Data-valor',
      hiddenByDefault: true,
      value: (l) => l.valueDate ?? '—',
    },
    { key: 'description', label: 'Descrição', required: true, value: (l) => l.description },
    {
      key: 'bankReference',
      label: 'Referência',
      hideOnMobile: true,
      value: (l) => l.bankReference ?? '—',
    },
    {
      key: 'direction',
      label: 'Sentido',
      hiddenByDefault: true,
      value: (l) => LINE_DIRECTION[l.direction],
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (l) => l.amount },
  ];
  private readonly linesUrl = computed(() => `finance/statements/${this.id()}/lines`);
  protected readonly lines = new ListState<StatementLine>(this.api, {
    url: () => this.linesUrl(),
    filterKeys: [],
    sortFields: [],
    limit: 50,
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.set(await this.api.get<BankStatement>(`finance/statements/${this.id()}`));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private set(s: BankStatement) {
    this.st.set(s);
    this.breadcrumbs.setCurrent(`Extracto ${s.account.code} ${s.periodTo}`);
  }
  protected async download() {
    const s = this.st()!;
    const r = await this.act.run(() => this.api.download(`finance/statements/${s.id}/file`));
    if (r) saveFile(r.blob, r.fileName ?? s.fileName);
  }
  protected open() {
    this.act.error.set(null);
    this.reason = '';
    this.dialog.set(true);
  }
  protected async confirmCancel() {
    const s = this.st()!;
    const r = await this.act.run(() =>
      this.api.post<BankStatement>(`finance/statements/${s.id}/cancel`, {
        expectedVersion: s.version,
        reason: this.reason,
      }),
    );
    if (!r) return;
    this.set(r);
    this.dialog.set(false);
    this.toasts.show('Extracto anulado.');
  }
  protected back() {
    void this.router.navigate(['/financas/extractos']);
  }
}
