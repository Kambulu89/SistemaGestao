import type { Routes } from '@angular/router';
import { accessGuard } from '../core/guards';
import { unsavedChangesGuard } from '../core/unsaved';

/** Finanças (Prompt 11). A API decide as permissões; a navegação filtrada é só usabilidade. */
const READ = [
  'finance.accounts.read',
  'finance.accounts.manage',
  'finance.cash.operate',
  'finance.treasury.manage',
  'finance.treasury.confirm',
];

const PAYMENTS = ['finance.payments.read', 'finance.payments.manage', 'finance.payments.confirm'];
const TITLES = ['finance.titles.read', 'finance.titles.manage'];
const STATEMENTS = ['finance.statements.read', 'finance.statements.import'];
const RECONCILIATION = ['finance.reconciliation.read', 'finance.reconciliation.manage'];
const FORECAST = ['finance.forecast.read', 'finance.forecast.manage', 'finance.forecast.publish'];
const BUDGETS = ['finance.budgets.read', 'finance.budgets.manage', 'finance.budgets.approve'];
const COLLECTIONS = [
  'finance.collections.read',
  'finance.collections.manage',
  'finance.collections.approve',
];
const BATCHES = [
  'finance.batches.read',
  'finance.batches.manage',
  'finance.batches.approve',
  'finance.batches.execute',
];

export const FINANCE_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'contas' },
  {
    path: 'contas',
    title: 'Contas e caixas',
    canActivate: [accessGuard],
    data: { anyOf: READ, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./accounts').then((m) => m.FinanceAccounts),
      },
      {
        path: 'nova',
        title: 'Nova conta financeira',
        canActivate: [accessGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { permission: 'finance.accounts.manage', anyScope: true },
        loadComponent: () => import('./account-form').then((m) => m.FinanceAccountForm),
      },
      {
        path: ':id',
        title: 'Conta financeira',
        loadComponent: () => import('./account-detail').then((m) => m.FinanceAccountDetail),
      },
    ],
  },
  {
    path: 'movimentos',
    title: 'Movimentos de tesouraria',
    canActivate: [accessGuard],
    data: { anyOf: READ, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./transactions').then((m) => m.FinanceTransactions),
      },
      {
        path: 'novo',
        title: 'Novo movimento',
        canActivate: [accessGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { anyOf: ['finance.treasury.manage', 'finance.cash.operate'], anyScope: true },
        loadComponent: () => import('./movement-form').then((m) => m.FinanceMovementForm),
      },
      {
        path: ':id',
        title: 'Movimento',
        loadComponent: () => import('./transaction-detail').then((m) => m.FinanceTransactionDetail),
      },
    ],
  },
  {
    path: 'transferencias/nova',
    title: 'Transferência entre contas',
    canActivate: [accessGuard],
    canDeactivate: [unsavedChangesGuard],
    data: { permission: 'finance.treasury.manage', anyScope: true },
    loadComponent: () => import('./transfer-form').then((m) => m.FinanceTransferForm),
  },
  {
    path: 'titulos',
    title: 'Carteira de títulos',
    canActivate: [accessGuard],
    data: { anyOf: TITLES, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./titles').then((m) => m.FinanceTitles),
      },
      {
        path: ':id',
        title: 'Título',
        loadComponent: () => import('./title-detail').then((m) => m.FinanceTitleDetail),
      },
    ],
  },
  {
    path: 'antiguidade',
    title: 'Antiguidade da carteira',
    canActivate: [accessGuard],
    data: { anyOf: TITLES, anyScope: true },
    loadComponent: () => import('./aging').then((m) => m.FinanceAging),
  },
  {
    path: 'pagamentos',
    title: 'Pagamentos e recebimentos',
    canActivate: [accessGuard],
    data: { anyOf: PAYMENTS, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./payments').then((m) => m.FinancePayments),
      },
      {
        path: 'novo',
        title: 'Novo pagamento ou recebimento',
        canActivate: [accessGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { permission: 'finance.payments.manage', anyScope: true },
        loadComponent: () => import('./payment-form').then((m) => m.FinancePaymentForm),
      },
      {
        path: ':id',
        title: 'Pagamento',
        loadComponent: () => import('./payment-detail').then((m) => m.FinancePaymentDetail),
      },
    ],
  },
  {
    path: 'lotes',
    title: 'Lotes de pagamento',
    canActivate: [accessGuard],
    data: { anyOf: BATCHES, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./batches').then((m) => m.FinanceBatches),
      },
      {
        path: 'novo',
        title: 'Novo lote de pagamento',
        canActivate: [accessGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { permission: 'finance.batches.manage', anyScope: true },
        loadComponent: () => import('./batch-form').then((m) => m.FinanceBatchForm),
      },
      {
        path: ':id',
        title: 'Lote de pagamento',
        loadComponent: () => import('./batch-detail').then((m) => m.FinanceBatchDetail),
      },
    ],
  },
  {
    path: 'extractos',
    title: 'Extractos bancários',
    canActivate: [accessGuard],
    data: { anyOf: STATEMENTS, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./statements').then((m) => m.FinanceStatements),
      },
      {
        path: 'importar',
        title: 'Importar extracto bancário',
        canActivate: [accessGuard],
        canDeactivate: [unsavedChangesGuard],
        data: { permission: 'finance.statements.import', anyScope: true },
        loadComponent: () => import('./statement-import').then((m) => m.FinanceStatementImport),
      },
      {
        path: ':id',
        title: 'Extracto bancário',
        loadComponent: () => import('./statement-detail').then((m) => m.FinanceStatementDetail),
      },
    ],
  },
  {
    path: 'adiantamentos-fornecedores',
    title: 'Adiantamentos a fornecedores',
    canActivate: [accessGuard],
    data: { anyOf: PAYMENTS, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./supplier-advances').then((m) => m.FinanceSupplierAdvances),
      },
      {
        path: ':id',
        title: 'Adiantamento a fornecedor',
        loadComponent: () =>
          import('./supplier-advance-detail').then((m) => m.FinanceSupplierAdvanceDetail),
      },
    ],
  },
  {
    path: 'previsao',
    title: 'Previsão de tesouraria',
    canActivate: [accessGuard],
    data: { anyOf: FORECAST, anyScope: true },
    loadComponent: () => import('./forecast').then((m) => m.FinanceForecast),
  },
  {
    path: 'previsao/cenarios',
    title: 'Cenários e versões da previsão',
    canActivate: [accessGuard],
    data: { anyOf: FORECAST, anyScope: true },
    loadComponent: () => import('./forecast-scenarios').then((m) => m.FinanceForecastScenarios),
  },
  {
    path: 'orcamentos',
    title: 'Orçamentos',
    canActivate: [accessGuard],
    data: { anyOf: BUDGETS, anyScope: true },
    children: [
      { path: '', loadComponent: () => import('./budgets').then((m) => m.FinanceBudgets) },
      {
        path: ':id',
        title: 'Orçamento',
        loadComponent: () => import('./budget-detail').then((m) => m.FinanceBudgetDetail),
      },
      {
        path: ':id/execucao',
        title: 'Execução do orçamento',
        loadComponent: () => import('./budget-execution').then((m) => m.FinanceBudgetExecution),
      },
    ],
  },
  {
    path: 'cobranca',
    title: 'Cobrança',
    canActivate: [accessGuard],
    data: { anyOf: COLLECTIONS, anyScope: true },
    loadComponent: () => import('./collections').then((m) => m.FinanceCollections),
  },
  {
    path: 'politicas-cobranca',
    title: 'Políticas de cobrança',
    canActivate: [accessGuard],
    data: { anyOf: COLLECTIONS, anyScope: true },
    loadComponent: () => import('./collection-policies').then((m) => m.FinanceCollectionPolicies),
  },
  {
    path: 'reembolsos',
    title: 'Reembolsos a clientes',
    canActivate: [accessGuard],
    data: { anyOf: PAYMENTS, anyScope: true },
    loadComponent: () => import('./refunds').then((m) => m.FinanceRefunds),
  },
  {
    path: 'conciliacao',
    title: 'Conciliação bancária',
    canActivate: [accessGuard],
    data: { anyOf: RECONCILIATION, anyScope: true },
    children: [
      {
        path: '',
        loadComponent: () => import('./reconciliation').then((m) => m.FinanceReconciliation),
      },
      {
        path: ':id',
        title: 'Conciliação da conta',
        loadComponent: () =>
          import('./reconciliation-workspace').then((m) => m.FinanceReconciliationWorkspace),
      },
    ],
  },
  {
    path: 'liquidacoes',
    title: 'Liquidações por entidade',
    canActivate: [accessGuard],
    data: { anyOf: ['finance.accounts.read', 'finance.accounts.manage'], anyScope: true },
    loadComponent: () => import('./finance-settings').then((m) => m.FinanceSettings),
  },
  {
    path: 'categorias',
    title: 'Categorias de tesouraria',
    canActivate: [accessGuard],
    data: { anyOf: READ, anyScope: true },
    loadComponent: () => import('./categories').then((m) => m.TreasuryCategories),
  },
];
