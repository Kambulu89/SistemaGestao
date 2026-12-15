import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../core/api';
import { money } from '../inventory/valuation-model';
import { EVENT_DOC, EVENT_STATUS, eventTone, type SalesEvent } from './integration-model';

/**
 * Contabilização de um documento de vendas (10.12): eventos enviados ao motor, com o estado, o lançamento e o erro.
 * Só aparece a quem pode consultar a integração.
 */
@Component({
  selector: 'app-sales-accounting',
  imports: [RouterLink],
  template: `
    @if (events(); as list) {
      @if (list.length) {
        <section class="card space-y-2" aria-labelledby="sa-title" data-testid="sales-accounting">
          <h2 id="sa-title" class="font-semibold">Contabilização</h2>
          <ul class="space-y-1 text-sm">
            @for (e of list; track e.id) {
              <li class="flex flex-wrap items-center gap-2">
                <span class="badge" [class]="tone(e.status)" data-testid="sa-status">{{
                  status(e.status)
                }}</span>
                {{ doc(e.documentType) }} · {{ e.sourceRef }}
                @if (e.total) {
                  · {{ money(e.total) }}
                }
                @if (e.entry) {
                  ·
                  <a
                    class="link"
                    data-testid="sa-entry"
                    [routerLink]="['/contabilidade/lancamentos', e.entry.id]"
                    >{{ e.entry.number ?? 'lançamento' }}</a
                  >
                }
                @if (e.error) {
                  · <em class="text-danger-text">{{ e.error }}</em>
                }
              </li>
            }
          </ul>
        </section>
      }
    }
  `,
})
export class SalesAccounting {
  readonly documentId = input.required<string>();
  readonly refreshKey = input<unknown>(null);
  private readonly api = inject(Api);
  protected readonly events = signal<SalesEvent[] | null>(null);
  protected readonly money = money;
  protected readonly tone = eventTone;
  protected readonly status = (s: string) => EVENT_STATUS[s] ?? s;
  protected readonly doc = (s: string) => EVENT_DOC[s] ?? s;

  constructor() {
    effect(() => {
      const id = this.documentId();
      this.refreshKey();
      untracked(() => {
        this.api
          .get<SalesEvent[]>(`sales/integration/document/${id}`)
          .then((x) => this.events.set(x))
          .catch(() => this.events.set(null));
      });
    });
  }
}
