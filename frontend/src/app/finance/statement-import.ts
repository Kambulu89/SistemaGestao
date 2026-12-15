import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { type HasUnsavedChanges, warnOnUnload } from '../core/unsaved';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { downloadText } from '../ui/csv';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField, FormSection } from '../ui/form-field';
import { Action } from '../ui/load';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  type BankStatement,
  issueRow,
  nextStatement,
  type StatementLine,
  type StatementOptions,
  type StatementPreview,
  statementTemplate,
} from './statements-model';

/**
 * Importar um extracto: conta bancária e ficheiro no formato `SG-EXTRACTO-1`. Primeiro confere-se (sem gravar): saldos
 * que fecham, continuidade com o último extracto da conta e duplicados; só um ficheiro sem problemas se importa.
 */
@Component({
  selector: 'app-finance-statement-import',
  imports: [
    FormsModule,
    EntityFormPage,
    FormSection,
    FormField,
    FieldControl,
    DataTable,
    CellDef,
    ErrorAlert,
  ],
  template: `
    <app-entity-form-page
      title="Importar extracto bancário"
      subtitle="O extracto entra inteiro ou não entra: confira primeiro."
      formId="finance-statement-import"
      [loading]="!opts()"
      [loadError]="loadError()"
      [saveError]="action.error()"
      [busy]="action.busy()"
      [dirty]="hasUnsavedChanges()"
      saveLabel="Importar"
      (save)="save()"
      (cancelled)="cancel()"
      (retry)="load()"
    >
      <app-form-section title="Ficheiro">
        <app-field label="Conta bancária" [required]="true" [error]="action.field('accountId')">
          <select
            appControl
            class="input"
            name="account"
            data-testid="bi-account"
            [ngModel]="accountId()"
            (ngModelChange)="onAccount($event)"
          >
            <option value="">—</option>
            @for (a of opts()?.accounts ?? []; track a.id) {
              <option [value]="a.id">{{ a.legalEntity.code }} · {{ a.code }} — {{ a.name }}</option>
            }
          </select>
        </app-field>
        @if (account(); as a) {
          <p class="text-sm text-muted md:col-span-2" data-testid="bi-chain">
            @if (next(); as n) {
              O próximo extracto desta conta começa em {{ n.from }} com saldo inicial
              {{ money(n.opening, a.currency) }}.
            } @else {
              Primeiro extracto desta conta.
            }
          </p>
        }
        <app-field
          label="Ficheiro (SG-EXTRACTO-1)"
          [required]="true"
          hint="Texto UTF-8 com «;». Os extractos dos bancos convertem-se para este formato."
          [error]="action.field('content')"
        >
          <input
            appControl
            type="file"
            accept=".csv,.txt"
            class="input"
            name="file"
            data-testid="bi-file"
            (change)="pick($event)"
          />
        </app-field>
        <div class="flex flex-wrap items-end gap-3 text-sm">
          <button type="button" class="link" data-testid="bi-template" (click)="template()">
            Descarregar modelo
          </button>
          <span class="text-muted">Formato descrito em docs/formats/extracto-sg-1.md.</span>
        </div>
      </app-form-section>

      @if (checkError(); as err) {
        <app-error-alert [error]="err" [showDetails]="true" />
      }

      @if (preview(); as p) {
        <section class="card space-y-3" aria-labelledby="bi-check-title" data-testid="bi-preview">
          <h2 id="bi-check-title" class="font-semibold">Conferência</h2>
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Período</dt>
              <dd>{{ p.periodFrom ?? '—' }} a {{ p.periodTo ?? '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Saldo inicial</dt>
              <dd class="tabular-nums">
                {{ p.openingBalance ? money(p.openingBalance, p.currency) : '—' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Créditos − débitos</dt>
              <dd class="tabular-nums">
                {{ money(p.totalCredits, p.currency) }} − {{ money(p.totalDebits, p.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Saldo final</dt>
              <dd class="tabular-nums" data-testid="bi-closing">
                {{ p.closingBalance ? money(p.closingBalance, p.currency) : '—' }}
              </dd>
            </div>
          </dl>
          @if (p.issues.length) {
            <div
              class="rounded-md bg-danger-soft p-3 text-sm text-danger-text"
              role="alert"
              data-testid="bi-issues"
            >
              <p class="font-semibold">
                {{ p.issues.length }} {{ p.issues.length === 1 ? 'problema' : 'problemas' }}:
                corrija o ficheiro.
              </p>
              <ul class="mt-1 list-inside list-disc">
                @for (i of issues(); track $index) {
                  <li>{{ i.message }}</li>
                }
              </ul>
            </div>
          } @else {
            <p class="rounded-md bg-success-soft p-3 text-sm text-success-text" data-testid="bi-ok">
              {{ p.linesCount }} {{ p.linesCount === 1 ? 'movimento' : 'movimentos' }}; os saldos
              fecham e o extracto continua o anterior.
            </p>
          }
          <app-data-table
            label="Movimentos do ficheiro"
            tableId="finance-statement-preview"
            [columns]="columns"
            [rows]="p.lines"
            [total]="p.lines.length"
            [limit]="200"
            emptyText="Sem movimentos válidos."
          >
            <ng-template appCell="amount" let-row>
              <span class="tabular-nums">{{ signedAmount(row) }}</span>
            </ng-template>
          </app-data-table>
          @if (p.linesCount > p.lines.length) {
            <p class="text-sm text-muted">
              Mostram-se os primeiros {{ p.lines.length }} de {{ p.linesCount }}.
            </p>
          }
        </section>
      }
    </app-entity-form-page>
  `,
})
export class FinanceStatementImport implements HasUnsavedChanges {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  protected readonly opts = signal<StatementOptions | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly checkError = signal<ApiError | null>(null);
  protected readonly preview = signal<StatementPreview | null>(null);
  protected readonly accountId = signal('');
  protected readonly action = new Action();
  protected readonly money = money;
  private content = '';
  private fileName = '';
  private readonly key = `ui-${crypto.randomUUID()}`;
  protected readonly account = computed(
    () => this.opts()?.accounts.find((a) => a.id === this.accountId()) ?? null,
  );
  protected readonly next = computed(() => {
    const a = this.account();
    return a ? nextStatement(a) : null;
  });
  /** Problemas pela ordem das linhas do ficheiro (os gerais primeiro). */
  protected readonly issues = computed(() =>
    [...(this.preview()?.issues ?? [])].sort((a, b) => (issueRow(a) ?? 0) - (issueRow(b) ?? 0)),
  );
  protected readonly columns: Column<StatementLine>[] = [
    { key: 'bookingDate', label: 'Data' },
    { key: 'description', label: 'Descrição', required: true },
    {
      key: 'bankReference',
      label: 'Referência',
      hideOnMobile: true,
      value: (l) => l.bankReference ?? '—',
    },
    {
      key: 'counterparty',
      label: 'Contraparte',
      hiddenByDefault: true,
      value: (l) => l.counterparty ?? '—',
    },
    { key: 'amount', label: 'Montante', align: 'end', value: (l) => l.amount },
  ];

  constructor() {
    warnOnUnload(this);
    void this.load();
  }

  hasUnsavedChanges() {
    return !!this.content;
  }

  protected signedAmount(l: StatementLine) {
    return (
      (l.direction === 'DEBIT' ? '−' : '+') + money(l.amount, this.preview()?.currency ?? undefined)
    );
  }

  protected async onAccount(id: string) {
    this.accountId.set(id);
    this.preview.set(null);
    this.checkError.set(null);
    await this.check();
  }

  protected async load() {
    this.loadError.set(null);
    try {
      const o = await this.api.get<StatementOptions>('finance/statements/options');
      if (o.accounts.length === 1) this.accountId.set(o.accounts[0].id);
      this.opts.set(o);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected template() {
    const a = this.account();
    downloadText(`extracto-${a?.code ?? 'modelo'}.csv`, statementTemplate(a));
  }

  protected async pick(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    this.preview.set(null);
    this.checkError.set(null);
    if (!file) return;
    this.fileName = file.name;
    this.content = await file.text();
    await this.check();
  }

  private async check() {
    if (!this.accountId() || !this.content) return;
    try {
      this.preview.set(
        await this.api.post<StatementPreview>('finance/statements/preview', {
          accountId: this.accountId(),
          fileName: this.fileName,
          content: this.content,
        }),
      );
    } catch (e) {
      this.checkError.set(ApiError.from(e));
    }
  }

  protected async save() {
    if (!this.preview()) await this.check();
    const r = await this.action.run(() =>
      this.api.post<BankStatement>('finance/statements', {
        requestKey: this.key,
        accountId: this.accountId(),
        fileName: this.fileName,
        content: this.content,
      }),
    );
    if (!r) return;
    this.content = '';
    this.toasts.show(
      `Extracto importado: ${r.linesCount} ${r.linesCount === 1 ? 'movimento' : 'movimentos'}.`,
    );
    await this.router.navigate(['/financas/extractos', r.id], { replaceUrl: true });
  }

  protected cancel() {
    void this.router.navigate(['/financas/extractos']);
  }
}
