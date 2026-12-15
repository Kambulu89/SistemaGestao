import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, ApiError } from '../core/api';
import { Breadcrumbs } from '../core/breadcrumbs';
import { AuditHistory } from '../ui/audit-history';
import { type Column, DataTable } from '../ui/data-table';
import { formatDateTime } from '../ui/dates';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { EntityFormPage } from '../ui/templates';
import { ToastService } from '../ui/toasts';
import { money } from '../inventory/valuation-model';
import {
  BUCKETS,
  ORIGIN,
  originLink,
  splitEvenly,
  sumAmounts,
  TITLE_KIND,
  TITLE_STATUS,
  type TitleDetail,
  titleTone,
} from './titles-model';

type Row = TitleDetail['schedule'][number];

/**
 * Título da carteira: factos da origem (fixos), total com notas, liquidado copiado da origem, prestações do plano em
 * vigor com o abatido e o atraso, histórico dos planos e novo plano (com motivo).
 */
@Component({
  selector: 'app-finance-title-detail',
  imports: [
    FormsModule,
    RouterLink,
    EntityFormPage,
    DataTable,
    FormField,
    FieldControl,
    Modal,
    ErrorAlert,
    AuditHistory,
  ],
  template: `
    <app-entity-form-page
      [title]="t() ? kindLabel(t()!.kind) + ' · ' + t()!.originRef : 'Título'"
      [subtitle]="t() ? t()!.party + ' · ' + t()!.legalEntity.code : ''"
      formId="finance-title-detail"
      [loading]="!t()"
      [loadError]="loadError()"
      [readOnly]="true"
      (cancelled)="back()"
      (retry)="load()"
    >
      @if (t(); as x) {
        <section class="card space-y-3" aria-label="Situação" data-testid="ttd-state">
          <div class="flex flex-wrap items-center gap-2">
            <span class="badge" [class]="tone(x.status)" data-testid="ttd-status">{{
              status(x.status)
            }}</span>
            <span class="text-sm text-muted">{{ origin(x.originType) }}</span>
            @if (link(x); as l) {
              <a class="link text-sm" [routerLink]="l" data-testid="ttd-origin">Ver o documento</a>
            }
          </div>
          <dl class="grid gap-2 text-sm sm:grid-cols-4">
            <div>
              <dt class="text-muted">Em aberto</dt>
              <dd class="text-lg font-semibold tabular-nums" data-testid="ttd-open">
                {{ money(x.open, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Total (com notas)</dt>
              <dd class="tabular-nums">{{ money(x.total, x.currency) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Liquidado</dt>
              <dd class="tabular-nums" data-testid="ttd-settled">
                {{ money(x.settled, x.currency) }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Próximo vencimento</dt>
              <dd>{{ x.nextDue ?? '—' }}</dd>
            </div>
            <div>
              <dt class="text-muted">Emissão · vencimento original</dt>
              <dd>{{ x.issueDate }} · {{ x.dueDate }}</dd>
            </div>
            <div>
              <dt class="text-muted">Valor original · notas</dt>
              <dd class="tabular-nums">{{ money(x.amount) }} · {{ money(x.adjustments) }}</dd>
            </div>
            <div>
              <dt class="text-muted">Em moeda funcional</dt>
              <dd class="tabular-nums">
                {{ x.functionalOpen ? money(x.functionalOpen) : 'sem câmbio' }}
              </dd>
            </div>
            <div>
              <dt class="text-muted">Sincronizado</dt>
              <dd>{{ when(x.syncedAt) }}</dd>
            </div>
          </dl>
          @if (x.can.replan) {
            <div class="flex flex-wrap gap-2">
              <button
                type="button"
                class="btn-secondary"
                data-testid="ttd-replan"
                (click)="openPlan()"
              >
                Replanear prestações
              </button>
            </div>
          }
        </section>

        <section class="card space-y-2" aria-labelledby="ttd-schedule-title">
          <h2 id="ttd-schedule-title" class="font-semibold">Prestações (plano {{ x.planNo }})</h2>
          <p class="text-sm text-muted">
            O liquidado abate as prestações mais antigas primeiro; uma nota posterior ao plano
            ajusta a última.
          </p>
          <app-data-table
            label="Prestações"
            tableId="finance-title-schedule"
            [columns]="columns"
            [rows]="x.schedule"
            [total]="x.schedule.length"
            [limit]="100"
          />
        </section>

        @if (x.plans.length > 1) {
          <section class="card space-y-2" aria-labelledby="ttd-plans-title" data-testid="ttd-plans">
            <h2 id="ttd-plans-title" class="font-semibold">Planos anteriores</h2>
            <ul class="space-y-1 text-sm">
              @for (p of x.plans; track p.planNo) {
                <li>
                  Plano {{ p.planNo }} · {{ p.installments.length }} prestação(ões) ·
                  {{ when(p.createdAt) }}{{ p.createdBy ? ' · ' + p.createdBy : '' }}
                  @if (p.reason) {
                    · <em>{{ p.reason }}</em>
                  }
                </li>
              }
            </ul>
          </section>
        }

        <app-audit-history entityType="finance_title" [entityId]="x.id" [refreshKey]="x.version" />
      }
    </app-entity-form-page>

    <app-modal title="Replanear prestações" [open]="planning()" (closed)="planning.set(false)">
      <app-error-alert [error]="act.error()" [showDetails]="false" />
      <p class="mb-3 text-sm">
        As prestações têm de somar o total do título,
        <strong>{{ money(t()?.total ?? '0', t()?.currency) }}</strong
        >. O plano actual fica no histórico.
      </p>
      <div class="mb-3 flex flex-wrap items-end gap-2">
        <app-field label="Dividir em">
          <input
            appControl
            class="input w-20"
            type="number"
            min="1"
            max="60"
            name="n"
            [(ngModel)]="split"
          />
        </app-field>
        <button type="button" class="btn-secondary" data-testid="ttd-split" (click)="doSplit()">
          Prestações iguais mensais
        </button>
      </div>
      <div class="space-y-2">
        @for (r of rows; track $index; let i = $index) {
          <div class="flex flex-wrap items-end gap-2">
            <app-field
              [label]="'Prestação ' + (i + 1)"
              [error]="act.field('installments.' + i + '.dueDate')"
            >
              <input
                appControl
                class="input"
                type="date"
                [name]="'d' + i"
                [(ngModel)]="r.dueDate"
              />
            </app-field>
            <app-field label="Montante" [error]="act.field('installments.' + i + '.amount')">
              <input
                appControl
                class="input w-36"
                inputmode="decimal"
                [name]="'a' + i"
                [attr.data-testid]="'ttd-amount-' + i"
                [(ngModel)]="r.amount"
              />
            </app-field>
          </div>
        }
      </div>
      <p class="mt-2 text-sm" data-testid="ttd-sum">Soma: {{ sum() ? money(sum()!) : '—' }}</p>
      @if (act.field('installments'); as e) {
        <p class="field-error">{{ e }}</p>
      }
      <app-field label="Motivo" [required]="true" [error]="act.field('reason')">
        <textarea
          appControl
          class="input min-h-16"
          name="reason"
          data-testid="ttd-reason"
          [(ngModel)]="reason"
        ></textarea>
      </app-field>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="planning.set(false)">Cancelar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="ttd-ok"
          [disabled]="act.busy()"
          (click)="savePlan()"
        >
          Guardar plano
        </button>
      </div>
    </app-modal>
  `,
})
export class FinanceTitleDetail {
  readonly id = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly toasts = inject(ToastService);
  private readonly breadcrumbs = inject(Breadcrumbs);
  protected readonly t = signal<TitleDetail | null>(null);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly planning = signal(false);
  protected readonly act = new Action();
  protected readonly money = money;
  protected readonly when = formatDateTime;
  protected readonly tone = titleTone;
  protected readonly link = originLink;
  protected readonly status = (s: string) => TITLE_STATUS[s] ?? s;
  protected readonly origin = (s: string) => ORIGIN[s] ?? s;
  protected readonly kindLabel = (k: 'RECEIVABLE' | 'PAYABLE') => TITLE_KIND[k];
  protected rows: { dueDate: string; amount: string }[] = [];
  protected split = 2;
  protected reason = '';
  protected readonly columns: Column<Row>[] = [
    { key: 'seq', label: 'N.º', value: (r) => String(r.seq) },
    { key: 'dueDate', label: 'Vencimento' },
    { key: 'amount', label: 'Montante', align: 'end', value: (r) => money(r.amount) },
    { key: 'paid', label: 'Abatido', align: 'end', value: (r) => money(r.paid) },
    { key: 'open', label: 'Em aberto', align: 'end', value: (r) => money(r.open) },
    {
      key: 'bucket',
      label: 'Antiguidade',
      value: (r) =>
        r.bucket ? (BUCKETS.find((b) => b[0] === r.bucket)?.[1] ?? r.bucket) : 'Liquidada',
    },
  ];

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected sum() {
    return sumAmounts(this.rows.map((r) => r.amount || '0'));
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.set(await this.api.get<TitleDetail>(`finance/titles/${this.id()}`));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }
  private set(t: TitleDetail) {
    this.t.set(t);
    this.breadcrumbs.setCurrent(t.originRef);
  }
  protected back() {
    void this.router.navigate(['/financas/titulos']);
  }
  protected openPlan() {
    const t = this.t()!;
    this.act.error.set(null);
    this.reason = '';
    this.rows = t.schedule.map((r) => ({ dueDate: r.dueDate, amount: r.amount }));
    this.planning.set(true);
  }
  protected doSplit() {
    const t = this.t()!;
    const n = Math.min(60, Math.max(1, Math.trunc(Number(this.split) || 1)));
    const first = t.nextDue && t.nextDue > t.issueDate ? t.nextDue : t.dueDate;
    this.rows = splitEvenly(t.total, n, first);
  }
  protected async savePlan() {
    const t = this.t()!;
    const res = await this.act.run(() =>
      this.api.post<TitleDetail>(`finance/titles/${t.id}/installments`, {
        expectedVersion: t.version,
        reason: this.reason,
        installments: this.rows.map((r) => ({
          dueDate: r.dueDate,
          amount: r.amount.trim().replace(',', '.'),
        })),
      }),
    );
    if (!res) return;
    this.set(res);
    this.planning.set(false);
    this.toasts.show('Plano de prestações guardado.');
  }
}
