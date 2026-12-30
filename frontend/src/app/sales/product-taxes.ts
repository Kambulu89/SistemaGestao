import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Api, ApiError } from '../core/api';
import { Workspace } from '../core/workspace';
import { ErrorAlert } from '../ui/error-alert';
import { Action } from '../ui/load';
import { ToastService } from '../ui/toasts';

interface ProductTaxes {
  version: number;
  taxCodeIds: string[];
  options: {
    id: string;
    code: string;
    name: string;
    kind: 'TAX' | 'WITHHOLDING';
    countryCode: string;
  }[];
  canManage: boolean;
}

/** Impostos e retenções a que o artigo está sujeito: só pré-preenchem as linhas das facturas. */
@Component({
  selector: 'app-product-taxes',
  imports: [ErrorAlert],
  template: `
    @if (loadError(); as err) {
      <app-error-alert [error]="err" [showDetails]="true" />
    }
    @if (data(); as d) {
      <section class="card space-y-3" aria-labelledby="pt-title" data-testid="product-taxes">
        <h2 id="pt-title" class="font-semibold">Impostos de venda</h2>
        <p class="text-sm text-muted">
          Pré-preenchem as linhas da factura. A retenção só aparece quando o cliente retém na fonte.
        </p>
        @if (!d.options.length) {
          <p class="text-sm">Ainda não há impostos configurados.</p>
        }
        <fieldset class="text-sm" [disabled]="!d.canManage">
          <legend class="sr-only">Impostos e retenções do artigo</legend>
          @for (o of d.options; track o.id) {
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                [attr.data-testid]="'pt-' + o.code"
                [checked]="selected().has(o.id)"
                (change)="toggle(o.id)"
              />
              {{ o.code }} — {{ o.name }} ({{ o.countryCode }})
              @if (o.kind === 'WITHHOLDING') {
                <span class="text-muted">· retenção</span>
              }
            </label>
          }
        </fieldset>
        @if (action.error(); as err) {
          <app-error-alert [error]="err" [showDetails]="true" />
        }
        @if (d.canManage && d.options.length) {
          <button
            type="button"
            class="btn-secondary"
            data-testid="pt-save"
            [disabled]="action.busy()"
            (click)="save()"
          >
            Guardar impostos
          </button>
        }
      </section>
    }
  `,
})
export class ProductTaxesCard {
  readonly productId = input.required<string>();
  private readonly api = inject(Api);
  private readonly toasts = inject(ToastService);
  private readonly workspace = inject(Workspace);
  protected readonly data = signal<ProductTaxes | null>(null);
  protected readonly selected = signal(new Set<string>());
  protected readonly action = new Action();
  protected readonly loadError = signal<ApiError | null>(null);
  private readonly canRead = computed(() =>
    ['sales.fiscal.read', 'sales.fiscal.manage', 'sales.fiscal.confirm'].some((p) =>
      this.workspace.canAny(p),
    ),
  );

  constructor() {
    effect(() => {
      const id = this.productId();
      if (!this.canRead()) return;
      untracked(() => void this.load(id));
    });
  }

  private async load(id: string) {
    this.data.set(null);
    this.loadError.set(null);
    try {
      this.apply(await this.api.get<ProductTaxes>(`sales/product-taxes/${id}`));
    } catch (e) {
      // Sem o módulo de vendas ou sem permissão, o cartão não aparece.
      const err = ApiError.from(e);
      if (err.status !== 403) this.loadError.set(err);
    }
  }

  private apply(d: ProductTaxes) {
    this.data.set(d);
    this.selected.set(new Set(d.taxCodeIds));
  }

  protected toggle(id: string) {
    const next = new Set(this.selected());
    if (!next.delete(id)) next.add(id);
    this.selected.set(next);
  }

  protected async save() {
    const d = this.data()!;
    const r = await this.action.run(() =>
      this.api.put<ProductTaxes>(`sales/product-taxes/${this.productId()}`, {
        taxCodeIds: [...this.selected()],
        expectedVersion: d.version,
      }),
    );
    if (!r) return;
    this.apply(r);
    this.toasts.show('Impostos do artigo guardados.');
  }
}
