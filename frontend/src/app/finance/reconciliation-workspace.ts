import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { ConfirmService } from '../ui/confirm';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { ListState } from '../ui/list-state';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import { TX_KIND } from './treasury-model';
import {
  AMBIGUITY,
  type AutoResult,
  criteriaText,
  lineSigned,
  type PendingReceipt,
  RECON_METHOD,
  RECON_STATUS,
  type Reconciliation,
  type ReconLine,
  reconTone,
  type ReconTx,
  type ReconWorkspace,
  selectionTotals,
  txSigned,
} from './reconciliation-model';

const STATE_TEXT: Record<string, string> = {
  empty: 'Escolha as linhas do extracto e os movimentos que se correspondem.',
  'too-few': 'Escolha pelo menos uma linha e um movimento.',
  'many-to-many':
    'Uma conciliação liga uma linha a vários movimentos, ou vários movimentos a uma linha — não vários a vários.',
  unbalanced:
    'As somas não são iguais. Explique a diferença antes de conciliar (por exemplo, registe a comissão na tesouraria e junte-a).',
  ready: 'As somas são iguais: pode conciliar.',
};

/**
 * Área de trabalho da conciliação de uma conta bancária: resumo banco × tesouraria, regras, conciliação automática,
 * selecção manual 1:N que tem de fechar, recebimentos pendentes (executados ao conciliar, por outra pessoa) e o
 * histórico com "Desfazer".
 */
@Component({
  selector: 'app-finance-reconciliation-workspace',
  imports: [
    FormsModule,
    EntityFormPage,
    DataTable,
    CellDef,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
  ],
  template: `
    <app-entity-form-page
      [title]="w() ? 'Conciliação ' + w()!.account.code : 'Conciliação bancária'"
      [subtitle]="w() ? w()!.account.legalEntity.code + ' · ' + w()!.account.name : ''"
      formId="finance-reconciliation"
      [loading]="!w()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (w(); as x) {
        <section class="card space-y-3" aria-labelledby="rw-summary-title">
          <h2 id="rw-summary-title" class="font-semibold">Banco e tesouraria</h2>
          @if (x.summary; as s) {
            <p class="text-sm text-muted">
              Período dos extractos importados: {{ s.periodFrom }} a {{ s.periodTo }}.
            </p>
            <dl class="grid gap-3 text-sm sm:grid-cols-3" data-testid="rw-summary">
              <div>
                <dt class="text-muted">Saldo final do banco</dt>
                <dd class="tabular-nums" data-testid="rw-bank-closing">
                  {{ money(s.bankClosing, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Saldo da tesouraria no fim do período</dt>
                <dd class="tabular-nums" data-testid="rw-book-closing">
                  {{ money(s.bookClosing, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Diferença</dt>
                <dd class="tabular-nums" data-testid="rw-closing-diff">
                  {{ money(s.closingDifference, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">No banco, por conciliar</dt>
                <dd class="tabular-nums">{{ money(s.unreconciledLines, x.account.currency) }}</dd>
              </div>
              <div>
                <dt class="text-muted">Na tesouraria, por conciliar</dt>
                <dd class="tabular-nums">
                  {{ money(s.unreconciledTransactions, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Por explicar</dt>
                <dd
                  class="font-semibold tabular-nums"
                  [class.text-danger-text]="s.unexplained !== '0.00'"
                  data-testid="rw-unexplained"
                >
                  {{ money(s.unexplained, x.account.currency) }}
                </dd>
              </div>
            </dl>
            @if (s.openingDifference !== '0.00') {
              <p class="text-sm text-warning-text">
                O saldo inicial do primeiro extracto difere da tesouraria em
                {{ money(s.openingDifference, x.account.currency) }}.
              </p>
            }
          } @else {
            <p class="text-sm text-muted">Ainda não há extractos importados nesta conta.</p>
          }
        </section>

        <section class="card space-y-3" aria-labelledby="rw-rules-title">
          <h2 id="rw-rules-title" class="font-semibold">Regras e conciliação automática</h2>
          <p class="text-sm" data-testid="rw-rules">
            @if (x.rules.configured) {
              Janela de datas: {{ x.rules.dateWindowDays }}
              {{ x.rules.dateWindowDays === 1 ? 'dia' : 'dias' }}. Tolerância para candidatos
              próximos: {{ money(x.rules.amountTolerance, x.account.currency) }}.
            } @else {
              Sem regras definidas: data e montante exactos.
            }
            A automática só liga uma linha a um movimento quando a escolha é única nos dois sentidos
            (mesmo sentido, montante igual, data dentro da janela e, havendo várias hipóteses, a
            referência). Nunca concilia com diferença.
          </p>
          @if (dialog() === null && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="true" />
          }
          @if (lastAuto(); as r) {
            <p class="text-sm" role="status" data-testid="rw-auto-result">
              Automática: {{ r.matched }} {{ r.matched === 1 ? 'conciliada' : 'conciliadas' }},
              {{ r.ambiguous }} para revisão, {{ r.unmatched }} sem candidato.
            </p>
          }
          @if (x.can.manage) {
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="btn-primary"
                data-testid="rw-auto"
                [disabled]="act.busy() || !x.lines.total"
                (click)="auto()"
              >
                Conciliar automaticamente
              </button>
              <button
                type="button"
                class="btn-secondary"
                data-testid="rw-rules-edit"
                (click)="openRules()"
              >
                Alterar regras
              </button>
            </div>
          }
        </section>

        @if (x.can.manage) {
          <section
            class="card space-y-2 lg:sticky lg:top-2 lg:z-10"
            aria-labelledby="rw-sel-title"
            data-testid="rw-selection"
          >
            <h2 id="rw-sel-title" class="font-semibold">Selecção</h2>
            <dl class="grid gap-2 text-sm sm:grid-cols-3">
              <div>
                <dt class="text-muted">Extracto ({{ selLines().length }})</dt>
                <dd class="tabular-nums" data-testid="rw-sel-lines">
                  {{ money(totals().lines, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Tesouraria ({{ selTx().length }})</dt>
                <dd class="tabular-nums" data-testid="rw-sel-tx">
                  {{ money(totals().transactions, x.account.currency) }}
                </dd>
              </div>
              <div>
                <dt class="text-muted">Diferença</dt>
                <dd
                  class="font-semibold tabular-nums"
                  [class.text-danger-text]="totals().difference !== '0.00'"
                  data-testid="rw-sel-diff"
                >
                  {{ money(totals().difference, x.account.currency) }}
                </dd>
              </div>
            </dl>
            <p class="text-sm" data-testid="rw-sel-state">{{ stateText(totals().state) }}</p>
            @if (dialog() === null && matchAct.error(); as err) {
              <app-error-alert [error]="err" [showDetails]="true" />
            }
            <div class="flex flex-wrap items-end gap-2">
              <div class="min-w-48 grow">
                <label class="label" for="rw-note">Nota (opcional)</label>
                <input
                  id="rw-note"
                  name="note"
                  class="input"
                  maxlength="300"
                  data-testid="rw-note"
                  [(ngModel)]="note"
                />
              </div>
              <button
                type="button"
                class="btn-primary"
                data-testid="rw-match"
                [disabled]="matchAct.busy() || totals().state !== 'ready'"
                (click)="match()"
              >
                Conciliar
              </button>
              <button type="button" class="btn-secondary" (click)="clear()">Limpar</button>
            </div>
          </section>
        }

        <section class="card space-y-2" aria-labelledby="rw-lines-title">
          <h2 id="rw-lines-title" class="font-semibold">
            Linhas do extracto por conciliar ({{ x.lines.total }})
          </h2>
          @if (x.lines.total > x.lines.items.length) {
            <p class="text-sm text-muted">
              Mostram-se as {{ x.lines.items.length }} mais antigas; concilie-as para ver as
              seguintes.
            </p>
          }
          <app-data-table
            label="Linhas do extracto por conciliar"
            tableId="finance-reconciliation-lines"
            [columns]="lineColumns"
            [rows]="x.lines.items"
            [total]="x.lines.items.length"
            [limit]="500"
            emptyText="Nada por conciliar no extracto."
          >
            <ng-template appCell="sel" let-row>
              <input
                type="checkbox"
                class="size-4"
                [attr.aria-label]="'Escolher a linha ' + row.lineNo + ' de ' + row.bookingDate"
                [attr.data-testid]="'rw-line-' + row.bankReference"
                [disabled]="!x.can.manage"
                [checked]="lineSel().has(row.id)"
                (change)="toggle(lineSel, row.id)"
              />
            </ng-template>
            <ng-template appCell="description" let-row>
              {{ row.description }}
              <span class="block text-xs text-muted"
                >{{ row.bankReference ?? ''
                }}{{ row.counterparty ? ' · ' + row.counterparty : '' }} · extracto
                {{ row.statementNumber ?? '' }} linha {{ row.lineNo }}</span
              >
            </ng-template>
            <ng-template appCell="amount" let-row>
              <span class="tabular-nums" [class.text-danger-text]="row.direction === 'DEBIT'">{{
                money(signedLine(row), x.account.currency)
              }}</span>
            </ng-template>
            <ng-template appCell="hint" let-row>
              @if (row.proposal; as p) {
                <span class="block text-xs" [attr.data-testid]="'rw-proposal-' + row.bankReference">
                  {{ criteria(p.criteria) }}
                </span>
                @if (x.can.manage) {
                  <button
                    type="button"
                    class="btn-secondary mt-1 text-xs"
                    [attr.data-testid]="'rw-use-' + row.bankReference"
                    (click)="useProposal(row)"
                  >
                    Escolher o par
                  </button>
                }
              } @else if (row.ambiguity; as a) {
                <span
                  class="badge bg-warning-soft text-warning-text"
                  [attr.data-testid]="'rw-ambiguous-' + row.bankReference"
                  >{{ ambiguity(a.reason) }} ({{ a.candidateIds.length }})</span
                >
              } @else if (row.near?.length) {
                <span class="block text-xs text-warning-text">
                  Próximo:
                  @for (n of row.near; track n.transactionId) {
                    diferença {{ money(n.difference, x.account.currency) }}
                  }
                </span>
              } @else {
                <span class="text-xs text-muted">Sem candidato</span>
              }
            </ng-template>
          </app-data-table>
        </section>

        <section class="card space-y-2" aria-labelledby="rw-tx-title">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 id="rw-tx-title" class="font-semibold">
              Movimentos da tesouraria por conciliar ({{ x.transactions.total }})
            </h2>
            <label class="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                class="size-4"
                data-testid="rw-only-candidates"
                [(ngModel)]="onlyCandidates"
              />
              Só os candidatos das linhas escolhidas
            </label>
          </div>
          <app-data-table
            label="Movimentos da tesouraria por conciliar"
            tableId="finance-reconciliation-transactions"
            [columns]="txColumns"
            [rows]="visibleTx()"
            [total]="visibleTx().length"
            [limit]="500"
            emptyText="Nada por conciliar na tesouraria."
          >
            <ng-template appCell="sel" let-row>
              <input
                type="checkbox"
                class="size-4"
                [attr.aria-label]="'Escolher o movimento de ' + row.valueDate + ' ' + row.amount"
                [attr.data-testid]="'rw-tx-' + (row.reference ?? row.id)"
                [disabled]="!x.can.manage"
                [checked]="txSel().has(row.id)"
                (change)="toggle(txSel, row.id)"
              />
            </ng-template>
            <ng-template appCell="description" let-row>
              {{ row.description }}
              <span class="block text-xs text-muted"
                >{{ kind(row.kind) }}{{ row.reference ? ' · ' + row.reference : ''
                }}{{ row.counterparty ? ' · ' + row.counterparty : '' }}</span
              >
            </ng-template>
            <ng-template appCell="amount" let-row>
              <span class="tabular-nums" [class.text-danger-text]="row.direction === 'OUT'">{{
                money(signedTx(row), x.account.currency)
              }}</span>
            </ng-template>
          </app-data-table>
        </section>

        @if (x.pendingReceipts.length) {
          <section class="card space-y-2" aria-labelledby="rw-pr-title">
            <h2 id="rw-pr-title" class="font-semibold">Recebimentos pendentes</h2>
            <p class="text-sm text-muted">
              Registados e ainda não executados. Conciliar um deles com a linha do banco executa-o:
              liquida as facturas e move a conta. Quem o registou não o executa.
            </p>
            <app-data-table
              label="Recebimentos pendentes"
              tableId="finance-reconciliation-receipts"
              [columns]="receiptColumns"
              [rows]="x.pendingReceipts"
              [total]="x.pendingReceipts.length"
              [limit]="200"
            >
              <ng-template appCell="sel" let-row>
                <input
                  type="checkbox"
                  class="size-4"
                  [attr.aria-label]="'Escolher o recebimento de ' + row.partyLabel"
                  [attr.data-testid]="'rw-receipt-' + (row.reference ?? row.id)"
                  [disabled]="!row.canExecute"
                  [checked]="receiptSel().has(row.id)"
                  (change)="toggle(receiptSel, row.id)"
                />
              </ng-template>
              <ng-template appCell="party" let-row>
                {{ row.partyLabel }}
                <span class="block text-xs text-muted"
                  >{{ row.reference ?? '' }} · registado por {{ row.createdBy ?? '—'
                  }}{{ row.canExecute ? '' : ' · não pode executar' }}</span
                >
              </ng-template>
              <ng-template appCell="amount" let-row>
                <span class="tabular-nums">{{ money(row.amount, x.account.currency) }}</span>
              </ng-template>
            </app-data-table>
          </section>
        }

        <section class="card space-y-2" aria-labelledby="rw-hist-title">
          <h2 id="rw-hist-title" class="font-semibold">Conciliações</h2>
          <app-data-table
            label="Conciliações da conta"
            tableId="finance-reconciliation-history"
            [columns]="histColumns"
            [rows]="history.page.value()?.items ?? []"
            [total]="history.page.value()?.total ?? 0"
            [loading]="history.page.loading()"
            [error]="history.page.error()"
            [offset]="history.offset()"
            [limit]="history.limit"
            emptyText="Ainda não há conciliações."
            (offsetChange)="history.goTo($event)"
            (retry)="history.reload()"
          >
            <ng-template appCell="criteria" let-row>
              <span class="text-sm">{{ criteria(row.criteria) }}</span>
              @if (row.note) {
                <span class="block text-xs text-muted">{{ row.note }}</span>
              }
              @if (row.undoReason) {
                <span class="block text-xs text-muted">Desfeita: {{ row.undoReason }}</span>
              }
            </ng-template>
            <ng-template appCell="total" let-row>
              <span class="tabular-nums">{{ money(row.total, x.account.currency) }}</span>
            </ng-template>
            <ng-template appCell="status" let-row>
              <span class="badge" [class]="tone(row.status)">{{ status(row.status) }}</span>
              @if (row.can?.undo) {
                <button
                  type="button"
                  class="btn-secondary ml-2 text-xs"
                  data-testid="rw-undo"
                  (click)="openUndo(row)"
                >
                  Desfazer
                </button>
              }
            </ng-template>
          </app-data-table>
        </section>
      }
    </app-entity-form-page>

    <app-modal
      title="Regras de conciliação da conta"
      [open]="dialog() === 'rules'"
      (closed)="dialog.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <app-field
        label="Janela de datas (dias)"
        hint="Diferença máxima entre a data do banco e a data-valor do movimento (0 a 31)."
        [required]="true"
        [error]="act.field('dateWindowDays')"
      >
        <input
          appControl
          type="number"
          min="0"
          max="31"
          step="1"
          class="input w-32"
          name="dateWindowDays"
          data-testid="rw-window"
          [(ngModel)]="window"
        />
      </app-field>
      <app-field
        label="Tolerância de montante"
        hint="Só para mostrar candidatos próximos; nunca se concilia com diferença."
        [required]="true"
        [error]="act.field('amountTolerance')"
      >
        <input
          appControl
          inputmode="decimal"
          class="input w-40"
          name="amountTolerance"
          data-testid="rw-tolerance"
          [(ngModel)]="tolerance"
        />
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="rw-rules-ok"
          [disabled]="act.busy()"
          (click)="saveRules()"
        >
          Guardar regras
        </button>
      </div>
    </app-modal>

    <app-modal
      title="Desfazer conciliação"
      [open]="dialog() === 'undo'"
      (closed)="dialog.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <p class="mb-2 text-sm">
        As linhas e os movimentos voltam a ficar por conciliar. Um recebimento executado ao
        conciliar continua executado.
      </p>
      <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
        <textarea
          appControl
          class="input min-h-16"
          name="reason"
          data-testid="rw-undo-reason"
          [(ngModel)]="reason"
        ></textarea>
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="rw-undo-ok"
          [disabled]="act.busy()"
          (click)="confirmUndo()"
        >
          Desfazer
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceReconciliationWorkspace {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly w = signal<ReconWorkspace | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal<'rules' | 'undo' | null>(null);
  protected readonly lastAuto = signal<AutoResult | null>(null);
  protected readonly lineSel = signal(new Set<string>());
  protected readonly txSel = signal(new Set<string>());
  protected readonly receiptSel = signal(new Set<string>());
  protected readonly act = new Action();
  protected readonly matchAct = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = reconTone;
  protected readonly criteria = criteriaText;
  protected readonly signedLine = lineSigned;
  protected readonly signedTx = txSigned;
  protected readonly status = (s: string) => RECON_STATUS[s] ?? s;
  protected readonly kind = (k: string) => TX_KIND[k] ?? k;
  protected readonly ambiguity = (r: string) => AMBIGUITY[r] ?? r;
  protected readonly stateText = (s: string) => STATE_TEXT[s] ?? s;
  protected note = '';
  protected window = 0;
  protected tolerance = '0';
  protected reason = '';
  private undoTarget: Reconciliation | null = null;
  protected readonly onlyCandidatesSig = signal(false);
  protected get onlyCandidates() {
    return this.onlyCandidatesSig();
  }
  protected set onlyCandidates(v: boolean) {
    this.onlyCandidatesSig.set(v);
  }

  protected readonly selLines = computed(() =>
    (this.w()?.lines.items ?? []).filter((l) => this.lineSel().has(l.id)),
  );
  protected readonly selTx = computed(() => [
    ...(this.w()?.transactions.items ?? []).filter((t) => this.txSel().has(t.id)),
    ...(this.w()?.pendingReceipts ?? []).filter((p) => this.receiptSel().has(p.id)),
  ]);
  protected readonly totals = computed(() => selectionTotals(this.selLines(), this.selTx()));
  /** Movimentos visíveis: todos, ou só os candidatos (propostos, ambíguos, exactos ou próximos) das linhas escolhidas. */
  protected readonly visibleTx = computed(() => {
    const all = this.w()?.transactions.items ?? [];
    if (!this.onlyCandidatesSig() || !this.selLines().length) return all;
    const ids = new Set<string>();
    for (const l of this.selLines()) {
      if (l.proposal) ids.add(l.proposal.transactionId);
      for (const c of l.ambiguity?.candidateIds ?? []) ids.add(c);
      for (const c of l.candidates ?? []) ids.add(c);
      for (const n of l.near ?? []) ids.add(n.transactionId);
    }
    return all.filter((t) => ids.has(t.id) || this.txSel().has(t.id));
  });

  protected readonly lineColumns: Column<ReconLine>[] = [
    { key: 'sel', label: 'Escolher', value: () => '' },
    { key: 'bookingDate', label: 'Data', value: (l) => l.valueDate ?? l.bookingDate },
    { key: 'description', label: 'Descrição', required: true, value: (l) => l.description },
    { key: 'amount', label: 'Montante', align: 'end', value: (l) => lineSigned(l) },
    { key: 'hint', label: 'Sugestão', value: () => '' },
  ];
  protected readonly txColumns: Column<ReconTx>[] = [
    { key: 'sel', label: 'Escolher', value: () => '' },
    { key: 'valueDate', label: 'Data-valor', value: (t) => t.valueDate },
    { key: 'description', label: 'Descrição', required: true, value: (t) => t.description },
    { key: 'amount', label: 'Montante', align: 'end', value: (t) => txSigned(t) },
  ];
  protected readonly receiptColumns: Column<PendingReceipt>[] = [
    { key: 'sel', label: 'Escolher', value: () => '' },
    { key: 'valueDate', label: 'Data-valor', value: (p) => p.valueDate },
    { key: 'party', label: 'Cliente', required: true, value: (p) => p.partyLabel },
    { key: 'amount', label: 'Montante', align: 'end', value: (p) => p.amount },
  ];
  protected readonly histColumns: Column<Reconciliation>[] = [
    { key: 'createdAt', label: 'Quando', value: (r) => formatDateTime(r.createdAt) },
    { key: 'method', label: 'Tipo', hideOnMobile: true, value: (r) => RECON_METHOD[r.method] },
    { key: 'criteria', label: 'Critérios', required: true, value: (r) => criteriaText(r.criteria) },
    { key: 'total', label: 'Montante', align: 'end', value: (r) => r.total },
    { key: 'status', label: 'Estado', value: (r) => RECON_STATUS[r.status] },
  ];
  private readonly historyUrl = computed(
    () => `finance/reconciliation/matches?accountId=${this.id()}`,
  );
  protected readonly history = new ListState<Reconciliation>(this.api, {
    url: () => this.historyUrl(),
    filterKeys: [],
    sortFields: [],
    limit: 25,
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
      const x = await this.api.get<ReconWorkspace>(`finance/reconciliation/accounts/${this.id()}`);
      this.w.set(x);
      this.breadcrumbs.setCurrent(`Conciliação ${x.account.code}`);
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private async refresh() {
    this.clear();
    await this.load();
    this.history.reload();
  }

  protected toggle(sel: WritableSignal<Set<string>>, id: string) {
    const next = new Set(sel());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    sel.set(next);
  }
  protected clear() {
    this.lineSel.set(new Set());
    this.txSel.set(new Set());
    this.receiptSel.set(new Set());
    this.note = '';
    this.matchAct.error.set(null);
  }
  protected useProposal(l: ReconLine) {
    if (!l.proposal) return;
    this.lineSel.set(new Set([l.id]));
    this.txSel.set(new Set([l.proposal.transactionId]));
    this.receiptSel.set(new Set());
  }

  protected async auto() {
    const x = this.w()!;
    const ok = await this.confirm.ask({
      title: 'Conciliação automática',
      message: `Liga as linhas de ${x.account.code} aos movimentos só quando a escolha é única e explicável (${
        x.rules.configured ? `janela de ${x.rules.dateWindowDays} dias` : 'data e montante exactos'
      }). O que for ambíguo fica para revisão. Pode desfazer cada ligação depois.`,
      confirmLabel: 'Conciliar',
    });
    if (!ok) return;
    const r = await this.act.run(() =>
      this.api.post<AutoResult>(`finance/reconciliation/accounts/${x.account.id}/auto`),
    );
    if (!r) return;
    this.lastAuto.set(r);
    this.toasts.show(
      `${r.matched} ${r.matched === 1 ? 'linha conciliada' : 'linhas conciliadas'}.`,
    );
    await this.refresh();
  }

  protected async match() {
    const x = this.w()!;
    const receipts = [...this.receiptSel()];
    if (receipts.length) {
      const ok = await this.confirm.ask({
        title: 'Executar recebimentos ao conciliar',
        message: `${receipts.length === 1 ? 'O recebimento escolhido é executado' : `Os ${receipts.length} recebimentos escolhidos são executados`}: liquida as facturas e move a conta ${x.account.code}. Não se desfaz ao desfazer a conciliação.`,
        confirmLabel: 'Conciliar e executar',
        danger: true,
      });
      if (!ok) return;
    }
    const r = await this.matchAct.run(() =>
      this.api.post<Reconciliation>('finance/reconciliation/matches', {
        accountId: x.account.id,
        lineIds: [...this.lineSel()],
        transactionIds: [...this.txSel()],
        paymentIds: receipts,
        ...(this.note.trim() ? { note: this.note.trim() } : {}),
      }),
    );
    if (!r) return;
    this.toasts.show('Conciliado.');
    await this.refresh();
  }

  protected openRules() {
    const x = this.w()!;
    this.act.error.set(null);
    this.window = x.rules.dateWindowDays;
    this.tolerance = x.rules.amountTolerance;
    this.dialog.set('rules');
  }
  protected async saveRules() {
    const x = this.w()!;
    const r = await this.act.run(() =>
      this.api.put(`finance/reconciliation/accounts/${x.account.id}/rules`, {
        dateWindowDays: Number(this.window),
        amountTolerance: String(this.tolerance),
        ...(x.rules.version ? { expectedVersion: x.rules.version } : {}),
      }),
    );
    if (!r) return;
    this.dialog.set(null);
    this.toasts.show('Regras guardadas.');
    await this.load();
  }

  protected openUndo(r: Reconciliation) {
    this.act.error.set(null);
    this.reason = '';
    this.undoTarget = r;
    this.dialog.set('undo');
  }
  protected async confirmUndo() {
    const t = this.undoTarget!;
    const r = await this.act.run(() =>
      this.api.post<Reconciliation>(`finance/reconciliation/matches/${t.id}/undo`, {
        expectedVersion: t.version,
        reason: this.reason,
      }),
    );
    if (!r) return;
    this.dialog.set(null);
    this.toasts.show('Conciliação desfeita.');
    await this.refresh();
  }

  protected back() {
    void this.router.navigate(['/financas/conciliacao']);
  }
}
