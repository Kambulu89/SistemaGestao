import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, ApiError } from '../core/api';
import { Workspace } from '../core/workspace';
import { CellDef, type Column, DataTable } from '../ui/data-table';
import { ErrorAlert } from '../ui/error-alert';
import { FieldControl, FormField } from '../ui/form-field';
import { Icon } from '../ui/icon';
import { Action } from '../ui/load';
import { Modal } from '../ui/modal';
import { PageHeader } from '../ui/page-header';
import { ErrorState } from '../ui/states';
import { ToastService } from '../ui/toasts';
import { CATEGORY_DIRECTION, type TreasuryCategory } from './treasury-model';

/** Categorias de tesouraria (classificam os movimentos e entram nas chaves contabilísticas `category_<código>`). */
@Component({
  selector: 'app-treasury-categories',
  imports: [
    FormsModule,
    PageHeader,
    DataTable,
    CellDef,
    Modal,
    FormField,
    FieldControl,
    ErrorAlert,
    ErrorState,
    Icon,
  ],
  template: `
    <app-page-header
      title="Categorias de tesouraria"
      subtitle="Classificam entradas e saídas (e servem as regras de contabilização); uma categoria inactiva deixa de poder ser escolhida."
    />
    @if (loadError()) {
      <app-error-state [error]="loadError()" (retry)="load()" />
    } @else {
      @if (canEdit()) {
        <div class="mb-3 flex justify-end">
          <button type="button" class="btn-primary" data-testid="tc-new" (click)="open(null)">
            <app-icon name="plus" [size]="16" />Nova categoria
          </button>
        </div>
      }
      <app-data-table
        label="Categorias de tesouraria"
        [columns]="columns"
        [rows]="rows()"
        [total]="rows().length"
        [limit]="1000"
        emptyText="Ainda não há categorias."
      >
        <ng-template appCell="actions" let-row>
          @if (canEdit()) {
            <button
              type="button"
              class="link"
              [attr.aria-label]="'Editar ' + row.code"
              (click)="open(row)"
            >
              Editar
            </button>
          }
        </ng-template>
      </app-data-table>
    }

    <app-modal
      [title]="form.id ? 'Editar categoria' : 'Nova categoria'"
      [open]="opened()"
      (closed)="opened.set(false)"
    >
      <app-error-alert [error]="action.error()" [showDetails]="false" />
      <div class="space-y-3">
        <app-field label="Código" [required]="true" [error]="action.field('code')">
          <input
            appControl
            class="input uppercase"
            name="code"
            data-testid="tc-code"
            [disabled]="!!form.id"
            [(ngModel)]="form.code"
          />
        </app-field>
        <app-field label="Nome" [required]="true" [error]="action.field('name')">
          <input
            appControl
            class="input"
            name="name"
            data-testid="tc-name"
            [(ngModel)]="form.name"
          />
        </app-field>
        <app-field label="Sentido" [required]="true" [error]="action.field('direction')">
          <select
            appControl
            class="input"
            name="direction"
            data-testid="tc-direction"
            [(ngModel)]="form.direction"
          >
            @for (d of directions; track d[0]) {
              <option [value]="d[0]">{{ d[1] }}</option>
            }
          </select>
        </app-field>
        @if (form.id) {
          <app-field label="Estado" [error]="action.field('status')">
            <select appControl class="input" name="status" [(ngModel)]="form.status">
              <option value="ACTIVE">Activa</option>
              <option value="INACTIVE">Inactiva</option>
            </select>
          </app-field>
        }
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="btn-secondary" (click)="opened.set(false)">Cancelar</button>
        <button
          type="button"
          class="btn-primary"
          data-testid="tc-save"
          [disabled]="action.busy()"
          (click)="save()"
        >
          Guardar
        </button>
      </div>
    </app-modal>
  `,
})
export class TreasuryCategories {
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  private readonly toasts = inject(ToastService);
  protected readonly rows = signal<TreasuryCategory[]>([]);
  protected readonly loadError = signal<ApiError | null>(null);
  protected readonly opened = signal(false);
  protected readonly action = new Action();
  protected readonly canEdit = computed(() => this.workspace.can('finance.accounts.manage'));
  protected form = this.blank();
  protected readonly directions = Object.entries(CATEGORY_DIRECTION);
  protected readonly columns: Column<TreasuryCategory>[] = [
    { key: 'code', label: 'Código', required: true },
    { key: 'name', label: 'Nome' },
    { key: 'direction', label: 'Sentido', value: (c) => CATEGORY_DIRECTION[c.direction] },
    {
      key: 'status',
      label: 'Estado',
      value: (c) => (c.status === 'ACTIVE' ? 'Activa' : 'Inactiva'),
    },
    { key: 'actions', label: 'Acções', required: true },
  ];

  constructor() {
    void this.load();
  }

  private blank() {
    return { id: '', version: 0, code: '', name: '', direction: 'BOTH', status: 'ACTIVE' };
  }

  protected async load() {
    this.loadError.set(null);
    try {
      this.rows.set(await this.api.get<TreasuryCategory[]>('finance/categories'));
    } catch (e) {
      this.loadError.set(ApiError.from(e));
    }
  }

  protected open(s: TreasuryCategory | null) {
    this.action.error.set(null);
    this.form = s
      ? {
          id: s.id,
          version: s.version,
          code: s.code,
          name: s.name,
          direction: s.direction,
          status: s.status,
        }
      : this.blank();
    this.opened.set(true);
  }

  protected async save() {
    const body = { name: this.form.name, direction: this.form.direction };
    const r = await this.action.run(() =>
      this.form.id
        ? this.api.patch<TreasuryCategory>(`finance/categories/${this.form.id}`, {
            ...body,
            status: this.form.status,
            expectedVersion: this.form.version,
          })
        : this.api.post<TreasuryCategory>('finance/categories', {
            ...body,
            code: this.form.code.trim().toUpperCase(),
          }),
    );
    if (!r) return;
    this.opened.set(false);
    this.toasts.show('Categoria guardada.');
    await this.load();
  }
}
