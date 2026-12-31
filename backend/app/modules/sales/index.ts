/** API pública de Vendas e Facturação (Prompt 10). */
export {
  customerAccess,
  CustomerService,
  customerSnapshot,
  SegmentService,
} from '#modules/sales/application/customer_service'
export {
  DiscountLimitService,
  DiscountRuleService,
  type PriceRequest,
  PriceListService,
  PricingService,
  resolvePrices,
} from '#modules/sales/application/pricing_service'
export {
  acceptedQuote,
  markQuoteConverted,
  quoteAccess,
  QuoteService,
  type QuoteView,
} from '#modules/sales/application/quote_service'
export {
  invoiceableOrder,
  orderAccess,
  OrderService,
  type OrderView,
  recordInvoiced,
  returnForNote,
} from '#modules/sales/application/order_service'
export {
  allocateFiscalNumber,
  FiscalService,
  resolveTaxes,
  resolveWithholdings,
  type TaxRequest,
  withholdingCodes,
} from '#modules/sales/application/fiscal_service'
export {
  invoiceAccess,
  InvoiceService,
  type InvoiceView,
} from '#modules/sales/application/invoice_service'
export {
  receiptAccess,
  ReceiptService,
  type ReceiptView,
} from '#modules/sales/application/receipt_service'
export {
  noteAccess,
  NoteService,
  type NoteView,
  pendingSalesRefunds,
  settleSalesRefund,
} from '#modules/sales/application/note_service'
export {
  enqueueFiscalDocument,
  FiscalIntegrationService,
  type FiscalSubmissionView,
  processFiscalQueue,
} from '#modules/sales/application/fiscal_integration_service'
export {
  CollectionService,
  creditExposure,
  customerReceivables,
  salesTitleSources,
} from '#modules/sales/application/collection_service'
export {
  generateContract,
  generateDueContracts,
  recurringAccess,
  RecurringService,
  type RecurringView,
} from '#modules/sales/application/recurring_service'
export {
  recordSalesEvent,
  salesAccountingOf,
  SalesIntegrationService,
  salesSettlements,
} from '#modules/sales/application/sales_integration_service'
export {
  customerOfPartner,
  reverseSalesReceipt,
  settleSalesReceipt,
} from '#modules/sales/application/receipt_service'
export {
  salesForecastItems,
  salesForecastPromises,
  type SalesForecastItem,
  type SalesForecastPromise,
} from '#modules/sales/application/forecast_reads'
export { TaxDefaultsService } from '#modules/sales/application/tax_defaults_service'
export { CustomerStatementService } from '#modules/sales/application/account_statement_service'
