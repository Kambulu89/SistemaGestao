import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { ConfirmService } from '../ui/confirm';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  BATCH_METHOD,
  BATCH_STATUS,
  type BatchCandidate,
  type BatchInstruction,
  batchTone,
  INSTRUCTION_STATUS,
  instructionTone,
  type PaymentBatch,
  paymentsOf,
} from './batches-model';
import { ORIGIN } from './titles-model';

type Reasoned = 'reject' | 'cancel';

/**
 * Lote de pagamento: em rascunho junta títulos a pagar (até ao em aberto, um título num só lote activo); submetido,
 * outra pessoa aprova ou rejeita; aprovado, outra pessoa executa — um pagamento por contraparte, e o que a origem
 * recusar fica falhado com o motivo.
 */
@Component({
  selector: 'app-finance-batch-detail',
  imports: [
    FormsModule,
    RouterLink,
    EntityFormPage,
    DataTable,
    CellDef,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="b() ? 'Lote ' + b()!.reference : 'Lote de pagamento'"
      [subtitle]="
        b() ? b()!.legalEntity.code + ' · ' + b()!.account.code + ' — ' + b()!.account.name : ''
      "
      formId="finance-batch-detail"
      [loading]="!b()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (b(); as x) {
        <section class="card space-y-3" aria-label="Estado" data-testid="fbd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(x.status)" data-testid="fbd-status">{{
              status(x.status)
            }}</span>
            @if (x.decisionReason) {
              <span class="text-sm text-muted" data-testid="fbd-reason-text">{{
                x.decisionReason
              }}</span>
            }
          </div>
          @if (x.status === 'APPROVED') {
            <p class="text-sm text-muted">Aprovado, ainda nada foi pago: falta a execução.</p>
          }
          @if (x.status === 'EXECUTED') {
            <p class="text-sm" data-testid="fbd-result">
              {{ x.executedCount }} {{ x.executedCount === 1 ? 'título pago' : 'títulos pagos' }}
              @if (x.failedCount) {
                · <span class="text-danger-text">{{ x.failedCount }} falharam (ver o motivo)</span>
              }
            </p>
          }
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Total</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="fbd-total">
                {{ money(x.total, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Títulos</dt>
              <dd data-testid="fbd-lines">{{ x.linesCount }}</dd>
            </div>
            <div>
              <dt class="text-muted">Meio · data</dt>
              <dd>{{ method(x.method) }} · {{ x.valueDate }}</dd>
            </div>
            @if (x.description) {
              <div>
                <dt class="text-muted">Descrição</dt>
                <dd>{{ x.description }}</dd>
              </div>
            }
          </dl>
          <ul class="space-y-0.5 text-sm">
            <li>Preparado por {{ x.createdBy ?? '—' }} em {{ when(x.createdAt) }}</li>
            @if (x.submittedBy) {
              <li>Submetido por {{ x.submittedBy }} em {{ when(x.submittedAt) }}</li>
            }
            @if (x.approvedBy) {
              <li>Aprovado por {{ x.approvedBy }} em {{ when(x.approvedAt) }}</li>
            }
            @if (x.executedBy) {
              <li>Executado por {{ x.executedBy }} em {{ when(x.executedAt) }}</li>
            }
          </ul>
          @if (dialog() === null && act.error(); as err) {
            <app-error-alert [error]="err" [showDetails]="true" />
          }
          <div class="flex flex-wrap gap-2">
            @if (x.can?.submit) {
              <button type="button" class="btn-primary" data-testid="fbd-submit" (click)="submit()">
                Submeter para aprovação
              </button>
            }
            @if (x.can?.approve) {
              <button
                type="button"
                class="btn-primary"
                data-testid="fbd-approve"
                (click)="approve()"
              >
                Aprovar
              </button>
            }
            @if (x.can?.execute) {
              <button
                type="button"
                class="btn-primary"
                data-testid="fbd-execute"
                (click)="execute()"
              >
                Executar
              </button>
            }
            @if (x.can?.reject) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fbd-reject"
                (click)="open('reject')"
              >
                Rejeitar
              </button>
            }
            @if (x.can?.cancel) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fbd-cancel"
                (click)="open('cancel')"
              >
                Cancelar lote
              </button>
            }
          </div>
        </section>

        <section class="card space-y-2" aria-labelledby="fbd-lines-title">
          <h2 id="fbd-lines-title" class="font-semibold">Instruções</h2>
          <app-data-table
            label="Instruções do lote"
            tableId="finance-batch-instructions"
            [columns]="columns()"
            [rows]="x.instructions ?? []"
            [total]="x.instructions?.length ?? 0"
            [limit]="200"
            emptyText="Ainda sem títulos: junte-os abaixo."
          >
            <ng-template appCell="originRef" let-row>
              <a class="link" [routerLink]="['/financas/titulos', row.titleId]">{{
                row.originRef
              }}</a>
              <span class="block text-xs text-muted">{{ origin(row.originType) }}</span>
            </ng-template>
            <ng-template appCell="amount" let-row>
              <span class="tabular-nums">{{ money(row.amount, x.currency) }}</span>
            </ng-template>
            <ng-template appCell="status" let-row>
              <span
                class="badge"
                [class]="itone(row.status)"
                [attr.data-testid]="'fbd-line-' + row.originRef"
                >{{ istatus(row.status) }}</span
              >
              @if (row.error) {
                <span class="block text-xs text-danger-text">{{ row.error }}</span>
              }
              @if (row.paymentId) {
                <a class="link block text-xs" [routerLink]="['/financas/pagamentos', row.paymentId]"
                  >Ver o pagamento</a
                >
              }
            </ng-template>
            <ng-template appCell="actions" let-row>
              @if (x.can?.edit) {
                <button
                  type="button"
                  class="link text-sm"
                  [attr.data-testid]="'fbd-remove-' + row.originRef"
                  (click)="remove(row)"
                >
                  Retirar
                </button>
              }
            </ng-template>
          </app-data-table>
          @if (groups().length && x.status !== 'EXECUTED') {
            <div class="text-sm" data-testid="fbd-payments">
              <p class="text-muted">A execução cria um pagamento por contraparte:</p>
              <ul class="list-inside list-disc">
                @for (g of groups(); track g.party) {
                  <li>
                    {{ g.party }} — {{ g.count }} {{ g.count === 1 ? 'título' : 'títulos' }} ·
                    <span class="tabular-nums">{{ money(g.total, x.currency) }}</span>
                  </li>
                }
              </ul>
            </div>
          }
        </section>

        @if (x.can?.edit) {
          <section class="card space-y-3" aria-labelledby="fbd-add-title">
            <h2 id="fbd-add-title" class="font-semibold">Juntar títulos a pagar</h2>
            <p class="text-sm text-muted">
              Títulos em aberto da entidade na moeda {{ x.currency }}. Um título só pode estar num
              lote activo.
            </p>
            @if (addAct.error(); as err) {
              <app-error-alert [error]="err" [showDetails]="true" />
            }
            <app-field label="Contraparte">
              <select
                appControl
                class="input"
                name="party"
                data-testid="fbd-party"
                [ngModel]="party()"
                (ngModelChange)="party.set($event)"
              >
                <option value="">Todas</option>
                @for (p of parties(); track p.key) {
                  <option [value]="p.key">{{ p.label }}</option>
                }
              </select>
            </app-field>
            @for (t of shown(); track t.id; let i = $index) {
              <app-field
                [label]="
                  t.originRef +
                  ' · ' +
                  t.party +
                  ' · vence ' +
                  t.dueDate +
                  ' · em aberto ' +
                  money(t.open, x.currency)
                "
                [hint]="t.inBatch ? 'Já está no lote ' + t.inBatch + '.' : ''"
                [error]="addError(t.id)"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <input
                    appControl
                    class="input w-40"
                    inputmode="decimal"
                    [name]="'c' + i"
                    [disabled]="!!t.inBatch"
                    [attr.data-testid]="'fbd-amount-' + t.originRef"
                    [(ngModel)]="amounts[t.id]"
                  />
                  @if (!t.inBatch) {
                    <button type="button" class="link text-sm" (click)="amounts[t.id] = t.open">
                      Tudo
                    </button>
                  }
                </div>
              </app-field>
            } @empty {
              <p class="text-sm text-muted">Sem títulos a pagar em aberto por juntar.</p>
            }
            @if (shown().length) {
              <button
                type="button"
                class="btn-secondary"
                data-testid="fbd-add"
                [disabled]="addAct.busy()"
                (click)="add()"
              >
                Juntar ao lote
              </button>
            }
          </section>
        }

        <app-audit-history entityType="finance_batch" [entityId]="x.id" [refreshKey]="x.version" />
      }
    </app-entity-form-page>

    <app-modal
      [title]="dialog() === 'reject' ? 'Rejeitar o lote' : 'Cancelar o lote'"
      [open]="dialog() !== null"
      (closed)="dialog.set(null)"
    >
      <app-error-alert [error]="act.error()" [showDetails]="true" />
      <p class="mb-2 text-sm">Os títulos ficam livres para outro lote. Não se altera depois.</p>
      <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
        <textarea
          appControl
          class="input min-h-16"
          name="reason"
          data-testid="fbd-reason"
          [(ngModel)]="reason"
        ></textarea>
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="dialog.set(null)">Voltar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="fbd-ok"
          [disabled]="act.busy()"
          (click)="decide()"
        >
          Confirmar
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceBatchDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly confirm = inject(ConfirmService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly b = signal<PaymentBatch | null>(null);
  protected readonly candidates = signal<BatchCandidate[]>([]);
  protected readonly party = signal('');
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly dialog = signal<Reasoned | null>(null);
  protected readonly act = new Action();
  protected readonly addAct = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = batchTone;
  protected readonly itone = instructionTone;
  protected readonly status = (s: string) => BATCH_STATUS[s as PaymentBatch['status']] ?? s;
  protected readonly istatus = (s: string) => INSTRUCTION_STATUS[s] ?? s;
  protected readonly method = (m: string) => BATCH_METHOD[m] ?? m;
  protected readonly origin = (o: string) => ORIGIN[o] ?? o;
  protected reason = '';
  protected amounts: Record<string, string> = {};
  protected readonly groups = computed(() => paymentsOf(this.b()?.instructions ?? []));
  /** Candidatos que ainda não estão neste lote. */
  private readonly free = computed(() => {
    const here = new Set((this.b()?.instructions ?? []).map((i) => i.titleId));
    return this.candidates().filter((c) => !here.has(c.id));
  });
  protected readonly parties = computed(() => {
    const out = new Map<string, string>();
    for (const c of this.free()) out.set(c.partyKey, c.party);
    return [...out].map(([key, label]) => ({ key, label }));
  });
  protected readonly shown = computed(() =>
    this.free().filter((c) => !this.party() || c.partyKey === this.party()),
  );
  private readonly allColumns: Column<BatchInstruction>[] = [
    { key: 'originRef', label: 'Título', required: true, value: (i) => i.originRef },
    { key: 'party', label: 'Contraparte', value: (i) => i.party },
    { key: 'dueDate', label: 'Vencimento', hideOnMobile: true },
    { key: 'amount', label: 'A pagar', align: 'end', value: (i) => i.amount },
    {
      key: 'titleOpen',
      label: 'Em aberto agora',
      align: 'end',
      hiddenByDefault: true,
      value: (i) => money(i.titleOpen),
    },
    { key: 'status', label: 'Estado', value: (i) => INSTRUCTION_STATUS[i.status] },
    { key: 'actions', label: 'Acções', value: () => '' },
  ];
  /** A coluna de acções só existe enquanto o lote se edita. */
  protected readonly columns = computed(() =>
    this.b()?.can?.edit ? this.allColumns : this.allColumns.filter((c) => c.key !== 'actions'),
  );

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load() {
    this.loadError.set(null);
    try {
      await this.set(await this.api.get<PaymentBatch>(`finance/batches/${this.id()}`));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  private async set(b: PaymentBatch) {
    this.b.set(b);
    this.breadcrumbs.setCurrent(`Lote ${b.reference}`);
    if (b.can?.edit) {
      this.candidates.set(
        await this.api.get<BatchCandidate[]>(`finance/batches/${b.id}/candidates`).catch(() => []),
      );
    } else this.candidates.set([]);
  }

  /** Pedido com `expectedVersion`; devolve o lote actualizado ou null (o erro fica na acção). */
  private async post(a: Action, path: string, body: Record<string, unknown> = {}) {
    const b = this.b()!;
    const r = await a.run(() =>
      this.api.post<PaymentBatch>(`finance/batches/${b.id}/${path}`, {
        expectedVersion: b.version,
        ...body,
      }),
    );
    if (r) await this.set(r);
    return r;
  }

  private lines() {
    return this.shown()
      .filter((t) => !t.inBatch)
      .filter((t) => {
        const v = (this.amounts[t.id] ?? '').trim();
        return v && !/^0+([.,]0*)?$/.test(v);
      });
  }

  protected addError(titleId: string) {
    const n = this.lines().findIndex((t) => t.id === titleId);
    return n >= 0
      ? this.addAct.field(`instructions.${n}.amount`) ||
          this.addAct.field(`instructions.${n}.titleId`)
      : null;
  }

  protected async add() {
    const lines = this.lines();
    if (!lines.length) {
      this.toasts.show('Indique o montante de pelo menos um título.');
      return;
    }
    const r = await this.post(this.addAct, 'instructions', {
      instructions: lines.map((t) => ({
        titleId: t.id,
        amount: this.amounts[t.id].trim().replace(',', '.'),
      })),
    });
    if (!r) return;
    this.amounts = {};
    this.toasts.show('Títulos juntos ao lote.');
  }

  protected async remove(row: BatchInstruction) {
    const r = await this.post(this.act, `instructions/${row.titleId}/remove`);
    if (r) this.toasts.show(`${row.originRef} retirado do lote.`);
  }

  protected async submit() {
    const x = this.b()!;
    const ok = await this.confirm.ask({
      title: 'Submeter para aprovação',
      message: `${x.linesCount} títulos, total ${money(x.total, x.currency)}. Depois de submetido o lote não se altera; outra pessoa aprova.`,
      confirmLabel: 'Submeter',
    });
    if (ok && (await this.post(this.act, 'submit'))) this.toasts.show('Submetido para aprovação.');
  }

  protected async approve() {
    const x = this.b()!;
    const ok = await this.confirm.ask({
      title: 'Aprovar o lote',
      message: `Aprova pagar ${money(x.total, x.currency)} a partir de ${x.account.code}? Aprovar não paga: falta a execução.`,
      confirmLabel: 'Aprovar',
    });
    if (ok && (await this.post(this.act, 'approve')))
      this.toasts.show('Aprovado: falta a execução.');
  }

  protected async execute() {
    const x = this.b()!;
    const ok = await this.confirm.ask({
      title: 'Executar o lote',
      message: `Confirma que saem ${money(x.total, x.currency)} da conta ${x.account.code}? Cria um pagamento por contraparte e liquida os títulos nas origens; o que a origem recusar fica falhado com o motivo. Não se altera depois.`,
      confirmLabel: 'Executar',
      danger: true,
    });
    if (!ok) return;
    const r = await this.post(this.act, 'execute');
    if (r)
      this.toasts.show(
        r.failedCount
          ? `Executado: ${r.executedCount} pagos, ${r.failedCount} falharam.`
          : `Executado: ${r.executedCount} pagos.`,
      );
  }

  protected open(d: Reasoned) {
    this.act.error.set(null);
    this.reason = '';
    this.dialog.set(d);
  }

  protected async decide() {
    const d = this.dialog()!;
    const r = await this.post(this.act, d, { reason: this.reason });
    if (!r) return;
    this.dialog.set(null);
    this.toasts.show(d === 'reject' ? 'Rejeitado: títulos livres.' : 'Cancelado: títulos livres.');
  }

  protected back() {
    void this.router.navigate(['/financas/lotes']);
  }
}
