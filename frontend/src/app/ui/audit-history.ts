import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { Api } from '../core/api';
import { Workspace } from '../core/workspace';
import { formatDateTime } from './dates';
import { ErrorAlert } from './error-alert';
import { Loadable } from './load';

interface AuditEvent {
  id: string;
  occurredAt: string;
  action: string;
  changes: Record<string, { from: unknown; to: unknown }> | null;
  actor: { fullName: string | null; email: string } | null;
}

/** Histórico de um registo (auditoria). Só aparece com `audit.read`; os outros membros não vêem a secção. */
@Component({
  selector: 'app-audit-history',
  imports: [ErrorAlert],
  template: `
    @if (allowed()) {
      <section class="card" aria-labelledby="history-title">
        <h2 id="history-title" class="font-semibold">Histórico</h2>
        <app-error-alert [error]="events.error()" />
        @if (events.loading()) {
          <p class="mt-2 text-sm text-muted">A carregar…</p>
        } @else if ((events.value() ?? []).length === 0) {
          <p class="mt-2 text-sm text-muted">Sem eventos.</p>
        } @else {
          <ol class="mt-3 space-y-3 border-l border-border pl-4">
            @for (e of events.value(); track e.id) {
              <li class="text-sm">
                <p>
                  <span class="font-medium">{{ actionLabel(e.action) }}</span>
                  <span class="text-muted">
                    · {{ e.actor?.fullName ?? e.actor?.email ?? 'Sistema' }} ·
                    {{ when(e.occurredAt) }}</span
                  >
                </p>
                @for (c of changes(e); track c.field) {
                  <p class="text-xs text-muted">{{ c.field }}: {{ c.from }} → {{ c.to }}</p>
                }
              </li>
            }
          </ol>
        }
      </section>
    }
  `,
})
export class AuditHistory {
  readonly entityType = input.required<string>();
  readonly entityId = input.required<string>();
  /** Muda para recarregar (ex.: versão do registo depois de guardar). */
  readonly refreshKey = input<unknown>(null);
  private readonly api = inject(Api);
  private readonly workspace = inject(Workspace);
  protected readonly allowed = computed(() => this.workspace.can('audit.read'));
  protected readonly when = formatDateTime;
  protected readonly events = new Loadable(
    async () =>
      (
        await this.api.page<AuditEvent>('audit-events', {
          entityType: this.entityType(),
          entityId: this.entityId(),
          limit: 20,
        })
      ).items,
  );

  constructor() {
    effect(() => {
      this.entityType();
      this.entityId();
      this.refreshKey();
      if (this.allowed()) untracked(() => void this.events.load());
    });
  }

  protected actionLabel(action: string) {
    const verb = action.split('.').pop() ?? action;
    const labels: Record<string, string> = {
      created: 'Criado',
      updated: 'Alterado',
      deleted: 'Eliminado',
      suspended: 'Suspenso',
      reactivated: 'Reactivado',
      invited: 'Convidado',
      invitation_accepted: 'Convite aceite',
      role_assigned: 'Perfil atribuído',
      role_unassigned: 'Perfil retirado',
      published: 'Publicado',
      retired: 'Retirado',
      submitted: 'Submetido',
      approved: 'Aprovado',
      accepted: 'Aceite',
      rejected: 'Rejeitado',
      checked: 'Conferido',
      reopened: 'Reaberto',
      confirmed: 'Confirmado',
      reversed: 'Estornado',
      closed: 'Fechado',
      cancelled: 'Anulado',
      picked: 'Separado',
      dispatched: 'Expedido',
      received: 'Recebido',
      issued: 'Entregue',
      released: 'Libertado',
      started: 'Iniciado',
      counted: 'Contado',
      line_added: 'Artigo acrescentado',
      justified: 'Justificado',
      recount_requested: 'Recontagem pedida',
      blocked: 'Bloqueado',
      unblocked: 'Desbloqueado',
      recalled: 'Recolhido',
      adjusted: 'Custo ajustado',
      accounts_set: 'Contas configuradas',
      retried: 'Repetido',
      purchase_receipt: 'Recepção de compra',
      sale_reservation: 'Reserva de venda',
      sale_release: 'Reserva libertada',
      sale_delivery: 'Entrega de venda',
      sale_return: 'Devolução de cliente',
      contact_added: 'Contacto acrescentado',
      contact_updated: 'Contacto alterado',
      bank_account_requested: 'Conta bancária registada',
      bank_account_approved: 'Conta bancária aprovada',
      bank_account_rejected: 'Conta bancária recusada',
      bank_account_deactivated: 'Conta bancária desactivada',
      document_added: 'Documento entregue',
      document_deactivated: 'Documento desactivado',
      step_approved: 'Etapa aprovada',
      copied: 'Copiada',
      amended: 'Revisto',
      opened: 'Propostas abertas',
      quote_received: 'Proposta registada',
      'rfq.issued': 'Emitido',
      'purchase_order.issued': 'Emitida',
      'purchase_invoice.validated': 'Validada',
      'purchase_invoice.created': 'Registada',
      'purchase_invoice.refused': 'Devolvida ao fornecedor',
      divergent: 'Com divergências',
      exception_approved: 'Excepção autorizada',
      exception_rejected: 'Excepção recusada',
      'purchase_receipt.confirmed': 'Confirmada',
      'purchase_receipt.reversed': 'Estornada',
      'purchase_receipt.created': 'Registada',
      'purchase_return.created': 'Registada',
      'purchase_return.confirmed': 'Confirmada',
      'purchase_return.cancelled': 'Anulada',
      'purchase_credit_note.created': 'Registada',
      'purchase_credit_note.validated': 'Validada',
      'purchase_credit_note.cancelled': 'Anulada',
      'procurement_payable.paid': 'Pagamento registado',
      'procurement_payable.accounting_retried': 'Contabilização repetida',
      'procurement_budget.created': 'Verba criada',
      'procurement_budget.updated': 'Verba alterada',
      'supplier_evaluation.published': 'Avaliação publicada',
      'supplier_evaluation.weights_updated': 'Pesos da avaliação alterados',
      'customer.created': 'Cliente criado',
      'customer.updated': 'Cliente alterado',
      'sales_product_taxes.updated': 'Impostos de venda alterados',
      'customer.credit_limit_changed': 'Limite de crédito alterado',
      'customer.status_changed': 'Estado do cliente alterado',
      'customer.address_added': 'Morada acrescentada',
      'customer.address_updated': 'Morada alterada',
      'customer_segment.created': 'Segmento criado',
      'customer_segment.updated': 'Segmento alterado',
      'price_list.created': 'Tabela criada',
      'price_list.updated': 'Tabela alterada',
      'price_list.line_added': 'Preço acrescentado',
      'price_list.line_updated': 'Preço alterado',
      'price_list.line_removed': 'Preço removido',
      'price_list.submitted': 'Submetida para aprovação',
      'price_list.approved': 'Aprovada',
      'price_list.rejected': 'Devolvida',
      'price_list.deactivated': 'Inactivada',
      'discount_rule.created': 'Regra criada',
      'discount_rule.updated': 'Regra alterada',
      'discount_rule.submitted': 'Submetida para aprovação',
      'discount_rule.approved': 'Aprovada',
      'discount_rule.rejected': 'Devolvida',
      'discount_rule.deactivated': 'Inactivada',
      'discount_limit.set': 'Limite de desconto definido',
      'discount_limit.removed': 'Limite de desconto removido',
      'sales_quote.created': 'Orçamento criado',
      'sales_quote.updated': 'Orçamento alterado',
      'sales_quote.submitted': 'Submetido',
      'sales_quote.approved': 'Aprovado',
      'sales_quote.rejected': 'Devolvido',
      'sales_quote.sent': 'Enviado ao cliente',
      'sales_quote.accepted': 'Aceite pelo cliente',
      'sales_quote.declined': 'Recusado pelo cliente',
      'sales_quote.revised': 'Revisto (nova versão)',
      'sales_quote.cancelled': 'Anulado',
      'sales_quote.converted': 'Convertido em encomenda',
      'sales_order.created': 'Encomenda criada',
      'sales_order.updated': 'Encomenda alterada',
      'sales_order.submitted': 'Submetida',
      'sales_order.approved': 'Aprovada e confirmada',
      'sales_order.rejected': 'Devolvida',
      'sales_order.reserved': 'Reservada no inventário',
      'sales_order.released': 'Reserva libertada',
      'sales_order.delivered': 'Expedida',
      'sales_order.closed': 'Fechada',
      'sales_order.cancelled': 'Anulada',
      'tax_code.created': 'Imposto criado',
      'tax_code.updated': 'Imposto alterado',
      'tax_rate.created': 'Taxa preparada',
      'tax_rate.updated': 'Taxa alterada',
      'tax_rate.deleted': 'Taxa apagada (rascunho)',
      'tax_rate.confirmed': 'Taxa confirmada',
      'tax_rate.retired': 'Taxa retirada',
      'tax_exemption.created': 'Isenção preparada',
      'tax_exemption.updated': 'Isenção alterada',
      'tax_exemption.confirmed': 'Isenção confirmada',
      'tax_exemption.retired': 'Isenção retirada',
      'tax_settings.updated': 'Arredondamento alterado',
      'fiscal_series.created': 'Série criada',
      'fiscal_series.updated': 'Série alterada',
      'fiscal_series.activated': 'Série activada',
      'fiscal_series.closed': 'Série fechada',
      'sales_invoice.created': 'Factura criada',
      'sales_invoice.updated': 'Factura alterada',
      'sales_invoice.issued': 'Emitida (simulação)',
      'sales_invoice.discarded': 'Rascunho descartado',
      'sales_receipt.registered': 'Recebimento registado',
      'fiscal_submission.accepted': 'Aceite (simulação)',
      'fiscal_submission.rejected': 'Rejeitada (simulação)',
      'fiscal_submission.requeued': 'Comunicação repetida',
      'fiscal_integration.settings_updated': 'Integração fiscal alterada',
      'fiscal_integration.contingency_started': 'Contingência activada',
      'fiscal_integration.contingency_ended': 'Contingência terminada',
      'collection.promise_created': 'Promessa de pagamento registada',
      'collection.promise_cancelled': 'Promessa anulada',
      'collection.activity_logged': 'Contacto de cobrança',
      'sales_recurring.created': 'Contrato criado',
      'sales_recurring.updated': 'Contrato alterado',
      'sales_recurring.version_created': 'Versão preparada',
      'sales_recurring.version_updated': 'Versão alterada',
      'sales_recurring.version_approved': 'Versão aprovada',
      'sales_recurring.version_discarded': 'Versão descartada',
      'sales_recurring.activated': 'Contrato activado',
      'sales_recurring.suspended': 'Contrato suspenso',
      'sales_recurring.resumed': 'Contrato retomado',
      'sales_recurring.ended': 'Contrato terminado',
      'sales_recurring.period_generated': 'Período gerado (rascunho)',
      'sales_integration.retried': 'Evento contabilístico repetido',
      'sales_integration.retried_failed': 'Eventos falhados repetidos',
      'sales.report.exported': 'Relatório de vendas exportado',
      'sales.account_statement.exported': 'Conta corrente exportada',
      'procurement.account_statement.exported': 'Conta corrente exportada',
      'financial_account.created': 'Conta financeira criada',
      'financial_account.updated': 'Conta financeira alterada',
      'treasury_category.created': 'Categoria de tesouraria criada',
      'treasury_category.updated': 'Categoria de tesouraria alterada',
      'cash_session.opened': 'Caixa aberta',
      'cash_session.closed': 'Caixa fechada',
      'treasury.movement_registered': 'Movimento registado (por confirmar)',
      'treasury.movement_recorded': 'Movimento registado na caixa',
      'treasury.transfer_registered': 'Transferência registada (por confirmar)',
      'treasury.movement_confirmed': 'Movimento confirmado',
      'treasury.movement_cancelled': 'Movimento cancelado',
      'treasury.movement_reversed': 'Movimento estornado',
      'treasury.event_retried': 'Evento contabilístico repetido',
      'finance_title.replanned': 'Prestações replaneadas',
      'finance_title.synced': 'Carteira sincronizada',
      'finance_payment.registered': 'Pagamento registado (por executar)',
      'finance_payment.receipt_registered': 'Recebimento registado (por executar)',
      'finance_payment.executed': 'Pagamento executado',
      'finance_payment.receipt_executed': 'Recebimento executado',
      'finance_payment.cancelled': 'Pagamento cancelado',
      'finance_settings.updated': 'Liquidações da entidade alteradas',
      'finance_batch.created': 'Lote de pagamento criado',
      'finance_batch.instructions_added': 'Títulos juntos ao lote',
      'finance_batch.instruction_removed': 'Título retirado do lote',
      'finance_batch.submitted': 'Lote submetido para aprovação',
      'finance_batch.approved': 'Lote aprovado (por executar)',
      'finance_batch.rejected': 'Lote rejeitado',
      'finance_batch.cancelled': 'Lote cancelado',
      'finance_batch.executed': 'Lote executado',
      'finance_statement.imported': 'Extracto importado',
      'finance_statement.cancelled': 'Extracto anulado',
      'finance_reconciliation.matched': 'Conciliação manual',
      'finance_reconciliation.undone': 'Conciliação desfeita',
      'finance_reconciliation.auto': 'Conciliação automática',
      'finance_reconciliation.rules_updated': 'Regras de conciliação alteradas',
      'finance_payment.reversal_requested': 'Estorno pedido',
      'finance_payment.reversed': 'Estornado',
      'finance_payment.reversal_rejected': 'Estorno recusado',
      'finance_payment.reversal_cancelled': 'Pedido de estorno anulado',
      'finance_payment.refund_executed': 'Reembolso pago',
      'finance_payment.supplier_advance_registered': 'Adiantamento a fornecedor registado',
      'finance_supplier_advance.applied': 'Adiantamento aplicado a factura',
      'finance_budget.created': 'Orçamento criado',
      'finance_budget.closed': 'Orçamento fechado',
      'finance_budget.report_exported': 'Execução do orçamento exportada',
      'finance_budget_settings.updated': 'Política de compras sem orçamento alterada',
      'finance_forecast_settings.updated': 'Contas sem efeito em caixa alteradas',
      'finance_forecast_scenario.created': 'Cenário da previsão criado',
      'finance_forecast_scenario.updated': 'Cenário da previsão alterado',
      'finance_forecast_scenario.archived': 'Cenário da previsão arquivado',
      'finance_cash_forecast.published': 'Versão da previsão publicada',
      'finance_forecast_minimum.updated': 'Saldo mínimo da previsão alterado',
      'finance_forecast.exported': 'Previsão exportada (CSV)',
      'procurement_commitment.budget_warning': 'Compromisso acima do orçamento (só aviso)',
      'procurement_commitment.no_budget_warning': 'Compromisso sem orçamento (só aviso)',
      'finance_budget_version.lines_saved': 'Linhas do orçamento guardadas',
      'finance_budget_version.revision_opened': 'Revisão do orçamento aberta',
      'finance_budget_version.discarded': 'Rascunho do orçamento descartado',
      'finance_budget_version.submitted': 'Versão do orçamento submetida',
      'finance_budget_version.approved': 'Versão do orçamento aprovada',
      'finance_budget_version.rejected': 'Versão do orçamento recusada',
      'finance_budget_version.activated': 'Versão do orçamento activada',
      'finance_collection_policy.created': 'Política de cobrança criada',
      'finance_collection_policy.submitted': 'Política de cobrança submetida',
      'finance_collection_policy.approved': 'Política de cobrança aprovada',
      'finance_collection_policy.rejected': 'Política de cobrança recusada',
      'finance_collection.generated': 'Acções de cobrança geradas',
      'finance_collection_action.done': 'Acção de cobrança feita',
      'finance_collection_action.cancelled': 'Acção de cobrança cancelada',
      'sales_note.created': 'Nota preparada',
      'sales_note.updated': 'Nota alterada',
      'sales_note.issued': 'Nota emitida',
      'sales_note.discarded': 'Rascunho descartado',
      'sales_note.credit_applied': 'Crédito usado noutra factura',
      'sales_refund.registered': 'Reembolso registado',
      'sales_refund.confirmed': 'Reembolso confirmado',
      'sales_refund.rejected': 'Reembolso recusado',
      'sales_refund.cancelled': 'Reembolso anulado',
      'sales_order.returned': 'Mercadoria devolvida',
      'sales_receipt.confirmed': 'Recebimento confirmado',
      'sales_receipt.rejected': 'Recebimento recusado',
      'sales_receipt.cancelled': 'Registo anulado',
      'sales_receipt.advance_applied': 'Adiantamento usado',
      terminated: 'Terminado',
      amendment_proposed: 'Adenda proposta',
      'purchase_contract.amended': 'Adenda aplicada',
      renewed: 'Renovado',
      amendment_rejected: 'Adenda recusada',
      amendment_cancelled: 'Adenda anulada',
      revised: 'Revisão aberta',
    };
    return labels[action] ?? labels[verb] ?? action;
  }

  protected changes(e: AuditEvent) {
    const show = (v: unknown) =>
      v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return Object.entries(e.changes ?? {}).map(([field, c]) => ({
      field,
      from: show(c.from),
      to: show(c.to),
    }));
  }
}
