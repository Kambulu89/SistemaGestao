import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import { PERMISSIONS } from '#modules/rbac/index'
import { FEATURES } from '#modules/subscription/index'
import {
  as,
  cleanDatabase,
  createUser,
  memberWithRoles,
  signIn,
  tenantWithAdmin,
} from '#tests/support/fixtures'

interface RouteInfo {
  method: string
  pattern: string
  middleware: { name: string; args?: Record<string, string> }[]
}

/** Todas as rotas registadas, com o nome e os argumentos de cada middleware nomeado. */
function routes(): RouteInfo[] {
  const out: RouteInfo[] = []
  for (const list of Object.values(router.toJSON())) {
    for (const route of list as any[]) {
      const store = route.middleware
      const entries: any[] =
        typeof store?.all === 'function' ? [...store.all()] : Array.isArray(store) ? store : []
      const middleware = entries
        .filter((m) => typeof m?.name === 'string')
        .map((m) => ({ name: m.name as string, args: m.args }))
      for (const method of route.methods as string[]) {
        if (method === 'HEAD') continue
        out.push({ method, pattern: route.pattern, middleware })
      }
    }
  }
  return out
}

const key = (r: RouteInfo) => `${r.method} ${r.pattern}`
const has = (r: RouteInfo, name: string) => r.middleware.some((m) => m.name === name)
const argsOf = (r: RouteInfo, name: string) =>
  r.middleware.filter((m) => m.name === name).map((m) => m.args ?? {})

/** Rotas sem sessão (cada uma com limites próprios e respostas genéricas). */
const PUBLIC = new Set([
  'GET /api/v1/health',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/password/forgot',
  'POST /api/v1/auth/password/reset',
  'POST /api/v1/auth/invitations/accept',
])

/** Rotas da conta (sessão, sem empresa em contexto). */
const ACCOUNT = new Set([
  'GET /api/v1/auth/me',
  'POST /api/v1/auth/logout',
  'GET /api/v1/auth/sessions',
  'DELETE /api/v1/auth/sessions/:id',
  'GET /api/v1/permissions',
])

/**
 * Rotas de empresa sem `can`, e porquê: a autorização é do próprio caso de uso (dados do próprio, aprovador da etapa,
 * acesso herdado do registo). Cada entrada tem testes funcionais que provam a regra.
 */
const SELF_AUTHORIZED: Record<string, string> = {
  'GET /api/v1/context': 'contexto da própria membership',
  'GET /api/v1/me/permissions': 'permissões do próprio',
  'GET /api/v1/me/notifications': 'filtra pelo destinatário',
  'POST /api/v1/me/notifications/read-all': 'só as do destinatário',
  'POST /api/v1/me/notifications/:id/read': 'só as do destinatário (404 nas outras)',
  'GET /api/v1/me/tasks': 'tarefas do próprio',
  'GET /api/v1/hr/employees':
    'âmbito RBAC de hr.* (empresa, entidade, filial, departamento, próprio) verificado no serviço',
  'POST /api/v1/hr/employees':
    'âmbito RBAC de hr.* (empresa, entidade, filial, departamento, próprio) verificado no serviço',
  'GET /api/v1/hr/employees/:id':
    'âmbito RBAC de hr.* (empresa, entidade, filial, departamento, próprio) verificado no serviço',
  'PATCH /api/v1/hr/employees/:id':
    'âmbito RBAC de hr.* (empresa, entidade, filial, departamento, próprio) verificado no serviço',
  'POST /api/v1/hr/employees/:id/status':
    'âmbito RBAC de hr.* (empresa, entidade, filial, departamento, próprio) verificado no serviço',
  'GET /api/v1/hr/requisitions':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/requisitions':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'GET /api/v1/hr/requisitions/:id':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'PATCH /api/v1/hr/requisitions/:id':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/requisitions/:id/submit':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/requisitions/:id/decision':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/requisitions/:id/close':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/requisitions/:id/cancel':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'GET /api/v1/hr/candidates':
    'candidatos de vagas visíveis ou registados pelo próprio (hr.recruitment.*) verificado no serviço',
  'POST /api/v1/hr/candidates': 'hr.recruitment.manage em algum âmbito verificado no serviço',
  'GET /api/v1/hr/candidates/:id':
    'candidatos de vagas visíveis ou registados pelo próprio (hr.recruitment.*) verificado no serviço',
  'PATCH /api/v1/hr/candidates/:id':
    'quem registou ou gere uma vaga do candidato (hr.recruitment.manage) verificado no serviço',
  'GET /api/v1/hr/applications':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/applications':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'GET /api/v1/hr/applications/:id':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/applications/:id/stage':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/applications/:id/interviews':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/applications/:id/evaluations':
    'entrevistador da entrevista ou hr.recruitment.manage no âmbito da vaga, verificado no serviço',
  'POST /api/v1/hr/applications/:id/offers':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'GET /api/v1/hr/interviews/mine': 'só as entrevistas atribuídas ao próprio membro',
  'PATCH /api/v1/hr/interviews/:id':
    'hr.recruitment.manage no âmbito da vaga, ou o entrevistador a marcar a sua como realizada',
  'PATCH /api/v1/hr/offers/:id':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/offers/:id/submit':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/offers/:id/decision':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/offers/:id/response':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/offers/:id/cancel':
    'âmbito RBAC de hr.recruitment.* sobre a colocação da vaga verificado no serviço',
  'POST /api/v1/hr/offers/:id/hire':
    'hr.recruitment.manage no âmbito da vaga e hr.manage na colocação do novo colaborador, verificados no serviço',
  'GET /api/v1/hr/employees/:id/onboarding':
    'âmbito RBAC de hr.read/hr.manage do colaborador verificado no serviço; o responsável conclui a sua tarefa',
  'POST /api/v1/hr/employees/:id/onboarding':
    'âmbito RBAC de hr.read/hr.manage do colaborador verificado no serviço; o responsável conclui a sua tarefa',
  'PATCH /api/v1/hr/onboarding-tasks/:id':
    'âmbito RBAC de hr.read/hr.manage do colaborador verificado no serviço; o responsável conclui a sua tarefa',
  'GET /api/v1/hr/employees/:id/contracts':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/employees/:id/contracts':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'GET /api/v1/hr/contracts/:id':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'PATCH /api/v1/hr/contracts/:id':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/activate':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/suspend':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/resume':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/terminate':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/cancel':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'POST /api/v1/hr/contracts/:id/amendments':
    'âmbito RBAC de hr.contracts.read/manage sobre a colocação do colaborador verificado no serviço',
  'GET /api/v1/hr/employees/:id/assignments':
    'âmbito RBAC de hr.read/hr.manage sobre a colocação (antiga e nova) verificado no serviço',
  'POST /api/v1/hr/employees/:id/assignments':
    'âmbito RBAC de hr.read/hr.manage sobre a colocação (antiga e nova) verificado no serviço',
  'GET /api/v1/hr/leave/types':
    'catálogo de tipos de ausência, necessário a quem pede (sem dados pessoais)',
  'GET /api/v1/hr/leave/me': 'só a ficha ligada à conta do próprio membro',
  'POST /api/v1/hr/leave/accruals':
    'hr.leave.manage no âmbito; só gera direitos dos colaboradores cobertos',
  'GET /api/v1/hr/employees/:id/leave':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'POST /api/v1/hr/employees/:id/leave/adjustments':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'GET /api/v1/hr/leave/requests':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'POST /api/v1/hr/leave/requests':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'POST /api/v1/hr/leave/requests/preview':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'GET /api/v1/hr/leave/requests/:id':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'POST /api/v1/hr/leave/requests/:id/decision':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'POST /api/v1/hr/leave/requests/:id/cancel':
    'próprio, chefia directa ou hr.leave.* no âmbito do colaborador, verificado no serviço',
  'GET /api/v1/hr/pay-components':
    'catálogo sem valores; exige uma permissão hr.compensation.* em qualquer âmbito (verificado no serviço)',
  'GET /api/v1/hr/payroll/runs/:id/payments':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (pagamentos com hr.payroll.pay)',
  'POST /api/v1/hr/payroll/obligations/:id/payments':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (pagamentos com hr.payroll.pay)',
  'POST /api/v1/hr/payroll/runs/:id/accounting':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (pagamentos com hr.payroll.pay)',
  'GET /api/v1/hr/payslips':
    'recibos do próprio colaborador (membership da sessão); sem permissão: só devolve os recibos ligados a quem pede',
  'GET /api/v1/hr/payslips/:id':
    'recibo em PDF: hr.payroll.* na entidade legal do lote ou o próprio colaborador, verificado no serviço',
  'GET /api/v1/hr/training/competencies':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/training/courses':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/training/sessions':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/training/sessions':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/training/sessions/:id':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/training/sessions/:id/enrollments':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/training/sessions/:id/complete':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/training/sessions/:id/cancel':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/training/enrollments/:id/result':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/training/costs':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/employees/:id/training':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/employees/:id/competencies':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'POST /api/v1/hr/employees/:id/certificates':
    'âmbito RBAC de hr.training.* sobre a colocação do colaborador (ou qualquer hr.training.* para sessões e catálogo) verificado no serviço',
  'GET /api/v1/hr/discipline/cases':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'GET /api/v1/hr/discipline/cases/:id':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'POST /api/v1/hr/employees/:id/discipline/cases':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'POST /api/v1/hr/discipline/cases/:id/events':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'POST /api/v1/hr/discipline/cases/:id/review':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'POST /api/v1/hr/discipline/cases/:id/close':
    'acesso restrito: âmbito RBAC de hr.discipline.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço',
  'GET /api/v1/hr/terminations':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'GET /api/v1/hr/terminations/:id':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/employees/:id/terminations':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'PATCH /api/v1/hr/terminations/:id':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/lines':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'PATCH /api/v1/hr/terminations/:id/lines/:lineId':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'DELETE /api/v1/hr/terminations/:id/lines/:lineId':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/submit':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/decision':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/cancel':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/settlement':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/complete':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'POST /api/v1/hr/terminations/:id/tasks':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'PATCH /api/v1/hr/termination-tasks/:id':
    'âmbito RBAC de hr.terminations.* sobre a colocação do colaborador, nunca o próprio, verificado no serviço (aprovação segregada; a liquidação exige também hr.payroll.manage)',
  'GET /api/v1/hr/me':
    'só a ficha ligada à conta do actor (e a equipa de que é chefia), resolvida no servidor; sem dados de outros fora disso',
  'PATCH /api/v1/hr/me':
    'só a ficha ligada à conta do actor (e a equipa de que é chefia), resolvida no servidor; sem dados de outros fora disso',
  'GET /api/v1/hr/team':
    'só a ficha ligada à conta do actor (e a equipa de que é chefia), resolvida no servidor; sem dados de outros fora disso',
  'GET /api/v1/hr/reports/headcount':
    'âmbito RBAC de hr.reports.read (ou hr.payroll.read por entidade legal na folha) verificado no serviço; só agregados',
  'GET /api/v1/hr/reports/turnover':
    'âmbito RBAC de hr.reports.read (ou hr.payroll.read por entidade legal na folha) verificado no serviço; só agregados',
  'GET /api/v1/hr/reports/leave':
    'âmbito RBAC de hr.reports.read (ou hr.payroll.read por entidade legal na folha) verificado no serviço; só agregados',
  'GET /api/v1/hr/reports/payroll':
    'âmbito RBAC de hr.reports.read (ou hr.payroll.read por entidade legal na folha) verificado no serviço; só agregados',
  'GET /api/v1/inventory/stock/balances':
    'âmbito RBAC de inventory.read / inventory.stock.manage sobre o armazém (entidade legal ou filial) e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/stock/movements':
    'âmbito RBAC de inventory.read / inventory.stock.manage sobre o armazém (entidade legal ou filial) e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/stock/postings/:id':
    'âmbito RBAC de inventory.read / inventory.stock.manage sobre o armazém (entidade legal ou filial) e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/stock/reconciliation':
    'âmbito RBAC de inventory.read / inventory.stock.manage sobre o armazém (entidade legal ou filial) e lista de acesso dos restritos, verificados no serviço',
  'POST /api/v1/inventory/stock/status-changes':
    'âmbito RBAC de inventory.read / inventory.stock.manage sobre o armazém (entidade legal ou filial) e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/documents':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'GET /api/v1/inventory/documents/:id':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'PUT /api/v1/inventory/documents/:id':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents/:id/check':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents/:id/reopen':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents/:id/confirm':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents/:id/close':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/documents/:id/cancel':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'POST /api/v1/inventory/document-confirmations/:id/reverse':
    'âmbito RBAC de inventory.documents.manage / inventory.documents.confirm sobre o armazém (entidade legal ou filial), acesso de operação e consulta pelo acesso aos armazéns, verificados no serviço',
  'GET /api/v1/inventory/transfers':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'GET /api/v1/inventory/transfers/destinations':
    'destinos de transferência: armazéns activos abertos ou visíveis ao membro, filtrados no serviço',
  'GET /api/v1/inventory/transfers/:id':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'PUT /api/v1/inventory/transfers/:id':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/submit':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/approve':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/accept':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/reject':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/pick':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/dispatch':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/receive':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/close':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'POST /api/v1/inventory/transfers/:id/cancel':
    'âmbito RBAC de inventory.transfers.manage / inventory.transfers.approve no armazém de origem ou de destino de cada passo, acesso de operação e consulta pelo acesso a um dos armazéns, verificados no serviço',
  'GET /api/v1/inventory/counts':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'GET /api/v1/inventory/counts/options':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'GET /api/v1/inventory/counts/:id':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'PUT /api/v1/inventory/counts/:id':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/start':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/count':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/lines':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/submit':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/justify':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/recount':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/approve':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'POST /api/v1/inventory/counts/:id/cancel':
    'âmbito RBAC de inventory.counts.manage (com acesso de operação) / inventory.counts.approve sobre o armazém (entidade legal ou filial), verificados no serviço',
  'GET /api/v1/inventory/lots':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'GET /api/v1/inventory/lots/:id':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'POST /api/v1/inventory/lots/:id/block':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'POST /api/v1/inventory/lots/:id/unblock':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'POST /api/v1/inventory/lots/:id/recall':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'GET /api/v1/inventory/serials':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'GET /api/v1/inventory/serials/:id':
    'consulta com inventory.read (saldos e movimentos só dos armazéns consultáveis) e gestão com inventory.lots.manage no âmbito de todos os armazéns do lote, verificados no serviço',
  'GET /api/v1/inventory/valuation':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'GET /api/v1/inventory/valuation/products/:id':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'POST /api/v1/inventory/valuation/adjustments':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'GET /api/v1/inventory/valuation/reconciliation':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'GET /api/v1/inventory/valuation/accounts':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'PUT /api/v1/inventory/valuation/accounts':
    'âmbito RBAC de inventory.valuation.read / inventory.valuation.manage sobre a entidade legal, verificado no serviço',
  'GET /api/v1/inventory/integrations/events':
    'âmbito RBAC de inventory.integrations.post sobre o armazém (entidade legal ou filial) e registo pelos armazéns consultáveis, verificados no serviço',
  'GET /api/v1/inventory/integrations/sales-orders':
    'âmbito RBAC de inventory.integrations.post sobre o armazém (entidade legal ou filial) e registo pelos armazéns consultáveis, verificados no serviço',
  'POST /api/v1/inventory/integrations/:kind':
    'âmbito RBAC de inventory.integrations.post sobre o armazém (entidade legal ou filial) e registo pelos armazéns consultáveis, verificados no serviço',
  'GET /api/v1/inventory/accounting-events':
    'âmbito RBAC de inventory.valuation.read / inventory.accounting.manage sobre a entidade legal, verificado no serviço',
  'POST /api/v1/inventory/accounting-events/retry':
    'âmbito RBAC de inventory.valuation.read / inventory.accounting.manage sobre a entidade legal, verificado no serviço',
  'GET /api/v1/inventory/reports/alerts':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/replenishment':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/expiry':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/turnover':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/movements':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/losses':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/consumption':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/inventory/reports/valued':
    'armazéns que o membro pode consultar (a regra dos saldos) e valores só com inventory.valuation.read na entidade legal, verificados no serviço',
  'GET /api/v1/procurement/suppliers':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'GET /api/v1/procurement/suppliers/lookup':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'GET /api/v1/procurement/suppliers/:id':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'PATCH /api/v1/procurement/suppliers/:id':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/contacts':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'PATCH /api/v1/procurement/suppliers/:id/contacts/:contactId':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/bank-accounts':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/supplier-bank-accounts/:id/:action':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/documents':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/supplier-documents/:id/deactivate':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/submit':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/approve':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/reject':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/suppliers/:id/suspend':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'GET /api/v1/procurement/settings/:kind':
    'permissões de fornecedores (read/manage/approve/bank) no âmbito da empresa, verificadas no serviço',
  'POST /api/v1/procurement/rfqs/:id/comparison':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/awards':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/rfq-awards/:id':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/rfq-awards/:id':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-awards/:id/submit':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-awards/:id/approve':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-awards/:id/reject':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-awards/:id/cancel':
    'âmbito RBAC de procurement.rfqs.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/orders':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/orders/options':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-awards/:id/orders':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/orders/:id':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/orders/:id':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/submit':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/approve':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/reject':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/issue':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/revise':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/cancel':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/orders/:id/close':
    'âmbito RBAC de procurement.orders.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/contracts':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/contracts/options':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/contracts/:id':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/contracts/:id':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts/:id/submit':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts/:id/approve':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts/:id/reject':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts/:id/amendments':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contracts/:id/:action':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/contract-amendments/:id/:action':
    'âmbito RBAC de procurement.contracts.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/receipts':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/receipts/expected':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/receipts/orders/:id':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/receipts':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/receipts/:id':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/receipts/:id':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/receipts/:id/confirm':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/receipts/:id/cancel':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/receipts/:id/reverse':
    'âmbito RBAC de procurement.receipts.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/invoices':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/invoices/orders/:id':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/invoices/:id':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/invoices/:id':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices/:id/validate':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices/:id/approve':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices/:id/reject':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices/:id/refuse':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/invoices/:id/cancel':
    'âmbito RBAC de procurement.invoices.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/returns':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/returns/receipts/:id':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/returns':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/returns/:id':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/returns/:id':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/returns/:id/confirm':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/returns/:id/cancel':
    'âmbito RBAC de procurement.returns.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/credit-notes':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/credit-notes/invoices/:id':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/credit-notes':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/credit-notes/:id':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/credit-notes/:id':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/credit-notes/:id/validate':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/credit-notes/:id/cancel':
    'âmbito RBAC de procurement.invoices.read/manage (notas de crédito) por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/budgets':
    'âmbito RBAC de procurement.budgets.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/budgets/options':
    'centros de custo activos das entidades em que o membro gere o orçamento (procurement.budgets.manage), filtrados no serviço',
  'POST /api/v1/procurement/budgets':
    'âmbito RBAC de procurement.budgets.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/budgets/:id':
    'âmbito RBAC de procurement.budgets.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/budgets/:id':
    'âmbito RBAC de procurement.budgets.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/payables':
    'âmbito RBAC de procurement.payables.read/pay por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/payables/:id':
    'âmbito RBAC de procurement.payables.read/pay por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/payables/:id/payments':
    'âmbito RBAC de procurement.payables.read/pay por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/payables/:id/accounting/retry':
    'âmbito RBAC de procurement.payables.read/pay por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/evaluations/weights':
    'pesos da avaliação da empresa: só configuração, sem dados de documentos; alterar exige procurement.settings',
  'GET /api/v1/procurement/evaluations/ranking':
    'âmbito RBAC de procurement.evaluations.read/manage verificado no serviço (publicar exige o âmbito da empresa)',
  'GET /api/v1/procurement/evaluations/suppliers/:id':
    'âmbito RBAC de procurement.evaluations.read/manage verificado no serviço (publicar exige o âmbito da empresa)',
  'POST /api/v1/procurement/evaluations/suppliers/:id':
    'âmbito RBAC de procurement.evaluations.read/manage verificado no serviço (publicar exige o âmbito da empresa)',
  'GET /api/v1/procurement/evaluations/:id':
    'âmbito RBAC de procurement.evaluations.read/manage verificado no serviço (publicar exige o âmbito da empresa)',
  'GET /api/v1/sales/customers':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'GET /api/v1/sales/customers/lookup':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'POST /api/v1/sales/customers':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'GET /api/v1/sales/customers/:id':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'PATCH /api/v1/sales/customers/:id':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'POST /api/v1/sales/customers/:id/credit':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'POST /api/v1/sales/customers/:id/status':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'POST /api/v1/sales/customers/:id/addresses':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'PATCH /api/v1/sales/customers/:id/addresses/:addressId':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'POST /api/v1/sales/customers/:id/contacts':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'PATCH /api/v1/sales/customers/:id/contacts/:contactId':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'GET /api/v1/sales/customers/:id/current-version':
    'clientes da empresa: sales.customers.read/manage/credit verificados no serviço',
  'GET /api/v1/sales/price-lists':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/price-lists/:id':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'PATCH /api/v1/sales/price-lists/:id':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/lines':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'PATCH /api/v1/sales/price-lists/:id/lines/:lineId':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'DELETE /api/v1/sales/price-lists/:id/lines/:lineId':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/copy':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/submit':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/approve':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/reject':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/price-lists/:id/deactivate':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/discount-rules':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/discount-rules':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/discount-rules/:id':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'PATCH /api/v1/sales/discount-rules/:id':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/discount-rules/:id/submit':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/discount-rules/:id/approve':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/discount-rules/:id/reject':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/discount-rules/:id/deactivate':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/discount-limits':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'PUT /api/v1/sales/discount-limits':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'DELETE /api/v1/sales/discount-limits/:id':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/sales/pricing/resolve':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/pricing/options':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/pricing/search/customers':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/pricing/search/products':
    'preços da empresa: sales.prices.read/manage/approve verificados no serviço (aprovar exige outra pessoa)',
  'GET /api/v1/sales/quotes':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'GET /api/v1/sales/quotes/options':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'GET /api/v1/sales/quotes/search/customers':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'GET /api/v1/sales/quotes/search/products':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'GET /api/v1/sales/quotes/:id':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'PATCH /api/v1/sales/quotes/:id':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/submit':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/approve':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/reject':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/send':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/accept':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/decline':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/revise':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'POST /api/v1/sales/quotes/:id/cancel':
    'âmbito RBAC de sales.quotes.read/manage/approve (empresa, entidade legal ou próprios) verificado no serviço',
  'GET /api/v1/sales/orders':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/orders/options':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/orders/addresses/:customerId':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/orders/search/customers':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/orders/search/products':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/from-quote':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/orders/:id':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'PATCH /api/v1/sales/orders/:id':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/submit':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/approve':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/reject':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/reserve':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/release':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/deliver':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/close':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'POST /api/v1/sales/orders/:id/cancel':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/fiscal/tax-codes':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/tax-codes':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/fiscal/tax-codes/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'PATCH /api/v1/sales/fiscal/tax-codes/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/tax-codes/:id/rates':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'PATCH /api/v1/sales/fiscal/tax-rates/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'DELETE /api/v1/sales/fiscal/tax-rates/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/tax-rates/:id/confirm':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/tax-rates/:id/retire':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/fiscal/exemptions':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/exemptions':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'PATCH /api/v1/sales/fiscal/exemptions/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/exemptions/:id/confirm':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/exemptions/:id/retire':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/product-taxes/:id':
    'impostos por omissão do artigo: sales.fiscal.read verificada no serviço',
  'PUT /api/v1/sales/product-taxes/:id':
    'impostos por omissão do artigo: sales.fiscal.manage verificada no serviço',
  'GET /api/v1/sales/tax-suggestions':
    'sugestão de impostos para as linhas: sales.invoices.manage na entidade, verificada no serviço',
  'GET /api/v1/sales/fiscal/settings':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'PUT /api/v1/sales/fiscal/settings/:legalEntityId':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/fiscal/series':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/series':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/fiscal/series/:id/numbers':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'PATCH /api/v1/sales/fiscal/series/:id':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/series/:id/activate':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/series/:id/close':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/fiscal/simulate':
    'configuração fiscal da empresa: sales.fiscal.read/manage/confirm verificados no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/invoices':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/invoices/options':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/invoices/search/customers':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/invoices/search/products':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/invoices/order-draft/:orderId':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'POST /api/v1/sales/invoices':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/invoices/:id/pdf':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço (só facturas emitidas)',
  'GET /api/v1/sales/invoices/:id':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'PATCH /api/v1/sales/invoices/:id':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'POST /api/v1/sales/invoices/:id/issue':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'POST /api/v1/sales/invoices/:id/discard':
    'âmbito RBAC de sales.invoices.read/manage/issue por entidade legal, verificado no serviço',
  'GET /api/v1/sales/receipts':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/receipts/options':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/receipts/search/customers':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/receipts/open-items/:legalEntityId/:customerId':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/receipts/:id/pdf':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (só recibos confirmados)',
  'GET /api/v1/sales/receipts/:id':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts/:id/confirm':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts/:id/reject':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts/:id/cancel':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts/:id/apply-advance':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/sales/receipts/:id/refunds':
    'âmbito RBAC de sales.receipts.read/manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'GET /api/v1/sales/notes':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'GET /api/v1/sales/notes/options':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'GET /api/v1/sales/notes/search/invoices':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'GET /api/v1/sales/notes/eligible/:invoiceId':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/notes':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'GET /api/v1/sales/notes/:id/pdf':
    'âmbito RBAC de sales.notes.read/manage/issue por entidade legal, verificado no serviço (só notas emitidas)',
  'GET /api/v1/sales/notes/:id':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'PATCH /api/v1/sales/notes/:id':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/notes/:id/issue':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/notes/:id/discard':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/notes/:id/apply-credit':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/notes/:id/refunds':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/refunds/:id/confirm':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/refunds/:id/reject':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/refunds/:id/cancel':
    'âmbito RBAC de sales.notes.read/manage/issue (reembolsos: sales.receipts.manage/confirm) por entidade legal, verificado no serviço (a nota de crédito e o reembolso exigem outra pessoa)',
  'POST /api/v1/sales/orders/:id/returns':
    'âmbito RBAC de sales.orders.read/manage/approve/fulfil (empresa, entidade legal ou próprias) verificado no serviço',
  'GET /api/v1/sales/fiscal/integration':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'PUT /api/v1/sales/fiscal/integration/:legalEntityId':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'POST /api/v1/sales/fiscal/integration/:legalEntityId/contingency':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'GET /api/v1/sales/fiscal/submissions':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'POST /api/v1/sales/fiscal/submissions/process':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'GET /api/v1/sales/fiscal/submissions/document/:type/:documentId':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'GET /api/v1/sales/fiscal/submissions/:id':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'POST /api/v1/sales/fiscal/submissions/:id/process':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'POST /api/v1/sales/fiscal/submissions/:id/requeue':
    'âmbito RBAC de sales.fiscal.read/manage por entidade legal, verificado no serviço (integração fiscal só em simulação; o adaptador oficial está bloqueado)',
  'GET /api/v1/sales/collections':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço (contas a receber calculadas dos documentos; promessa não é pagamento)',
  'GET /api/v1/sales/customers/:id/statement':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/suppliers/:id/statement':
    'âmbito RBAC de procurement.payables.read/pay por entidade legal, verificado no serviço',
  'GET /api/v1/sales/collections/:customerId':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço (contas a receber calculadas dos documentos; promessa não é pagamento)',
  'POST /api/v1/sales/collections/:customerId/promises':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço (contas a receber calculadas dos documentos; promessa não é pagamento)',
  'POST /api/v1/sales/collections/:customerId/activities':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço (contas a receber calculadas dos documentos; promessa não é pagamento)',
  'POST /api/v1/sales/collection-promises/:id/cancel':
    'âmbito RBAC de sales.collections.read/manage por entidade legal, verificado no serviço (contas a receber calculadas dos documentos; promessa não é pagamento)',
  'GET /api/v1/sales/recurring':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'GET /api/v1/sales/recurring/options':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'GET /api/v1/sales/recurring/search/customers':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'GET /api/v1/sales/recurring/search/products':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/generate':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'GET /api/v1/sales/recurring/:id':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'PATCH /api/v1/sales/recurring/:id':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/versions':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/activate':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/suspend':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/resume':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/end':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring/:id/generate':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'PATCH /api/v1/sales/recurring-versions/:id':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring-versions/:id/approve':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'POST /api/v1/sales/recurring-versions/:id/discard':
    'âmbito RBAC de sales.recurring.read/manage/approve por entidade legal, verificado no serviço (versões aprovadas por outra pessoa; a geração só cria rascunhos)',
  'GET /api/v1/sales/integration/events':
    'âmbito RBAC de sales.integration.read/manage por entidade legal, verificado no serviço (eventos idempotentes; liquidações para as finanças)',
  'POST /api/v1/sales/integration/events/retry-failed':
    'âmbito RBAC de sales.integration.read/manage por entidade legal, verificado no serviço (eventos idempotentes; liquidações para as finanças)',
  'POST /api/v1/sales/integration/events/:id/retry':
    'âmbito RBAC de sales.integration.read/manage por entidade legal, verificado no serviço (eventos idempotentes; liquidações para as finanças)',
  'GET /api/v1/sales/integration/document/:documentId':
    'âmbito RBAC de sales.integration.read/manage por entidade legal, verificado no serviço (eventos idempotentes; liquidações para as finanças)',
  'GET /api/v1/finance/options':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/categories':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/categories':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço (categorias: só com finance.accounts.manage em toda a empresa)',
  'PATCH /api/v1/finance/categories/:id':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço (categorias: só com finance.accounts.manage em toda a empresa)',
  'GET /api/v1/finance/accounts':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/accounts':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/accounts/:id':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'PATCH /api/v1/finance/accounts/:id':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/accounts/:id/sessions':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/accounts/:id/sessions':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/cash-sessions/:id/close':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/transactions':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/transactions':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/transfers':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/transactions/:id':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/transactions/:id/confirm':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço (confirmar exige outra pessoa)',
  'POST /api/v1/finance/transactions/:id/cancel':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/transactions/:id/reverse':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/events':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/events/:id/retry':
    'âmbito RBAC de finance.accounts.read/manage, finance.cash.operate e finance.treasury.manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/titles':
    'âmbito RBAC de finance.titles.read/manage por entidade legal, verificado no serviço (sincroniza as origens que o membro vê antes de listar)',
  'GET /api/v1/finance/titles/aging':
    'âmbito RBAC de finance.titles.read/manage por entidade legal, verificado no serviço (sincroniza as origens que o membro vê antes de calcular)',
  'POST /api/v1/finance/titles/sync':
    'âmbito RBAC de finance.titles.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/titles/:id':
    'âmbito RBAC de finance.titles.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/finance/titles/:id/installments':
    'âmbito RBAC de finance.titles.read/manage por entidade legal, verificado no serviço (replanear exige motivo; o plano anterior fica)',
  'GET /api/v1/finance/payments':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/payments/options':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/payments/open-titles':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payments':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/payments/:id':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payments/:id/confirm':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço (executar exige outra pessoa)',
  'POST /api/v1/finance/payments/:id/cancel':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/settings':
    'âmbito RBAC de finance.accounts.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/settings/:legalEntityId':
    'âmbito RBAC de finance.accounts.manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/statements':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'POST /api/v1/finance/statements':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'GET /api/v1/finance/statements/options':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'POST /api/v1/finance/statements/preview':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'GET /api/v1/finance/statements/:id':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'GET /api/v1/finance/statements/:id/lines':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'GET /api/v1/finance/statements/:id/file':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'POST /api/v1/finance/statements/:id/cancel':
    'âmbito RBAC de finance.statements.read/import por entidade legal, verificado no serviço',
  'GET /api/v1/finance/reconciliation/accounts':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/reconciliation/accounts/:id':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/reconciliation/accounts/:id/rules':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/finance/reconciliation/accounts/:id/auto':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/reconciliation/matches':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/finance/reconciliation/matches':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/reconciliation/matches/:id':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/finance/reconciliation/matches/:id/undo':
    'âmbito RBAC de finance.reconciliation.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payments/:id/reversal':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'GET /api/v1/finance/payment-reversals':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'GET /api/v1/finance/payment-reversals/:id':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payment-reversals/:id/execute':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payment-reversals/:id/reject':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'POST /api/v1/finance/payment-reversals/:id/cancel':
    'âmbito RBAC de finance.payments.read/manage/confirm/reverse por entidade legal, verificado no serviço',
  'GET /api/v1/finance/refunds':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/refunds/:id/execute':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/supplier-advances':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/supplier-advances':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/supplier-advances/options':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/supplier-advances/:id':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'POST /api/v1/finance/supplier-advances/:id/apply':
    'âmbito RBAC de finance.payments.read/manage/confirm por entidade legal, verificado no serviço',
  'GET /api/v1/finance/collection-policies':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-policies':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/collection-policies/:id':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'PATCH /api/v1/finance/collection-policies/:id':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-policies/:id/submit':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-policies/:id/approve':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-policies/:id/reject':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/collections':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collections/generate':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/collection-actions':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-actions/:id/done':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/collection-actions/:id/cancel':
    'âmbito RBAC de finance.collections.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/entities':
    'âmbito RBAC de finance.forecast.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast':
    'âmbito RBAC de finance.forecast.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/items':
    'âmbito RBAC de finance.forecast.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/settings':
    'âmbito RBAC de finance.forecast.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/forecast/settings':
    'âmbito RBAC de finance.forecast.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/scenarios':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'POST /api/v1/finance/forecast/scenarios':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/scenarios/:id':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/forecast/scenarios/:id':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'POST /api/v1/finance/forecast/scenarios/:id/archive':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/scenarios/:id/evaluate':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/compare':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/versions':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'POST /api/v1/finance/forecast/versions':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/versions/:id':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/forecast/minimum-balance':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/versions/:id/actuals':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/forecast/export':
    'âmbito RBAC de finance.forecast.read/manage/publish por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budget-settings':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/budget-settings':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets/options':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budgets':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets/:id':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budgets/:id/revisions':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budgets/:id/close':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets/:id/report':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets/:id/report/export':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budgets/:id/reconciliation':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budget-versions/:id':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'PUT /api/v1/finance/budget-versions/:id/lines':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budget-versions/:id/discard':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/budget-versions/:id/check':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budget-versions/:id/submit':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budget-versions/:id/approve':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budget-versions/:id/reject':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'POST /api/v1/finance/budget-versions/:id/activate':
    'âmbito RBAC de finance.budgets.read/manage/approve por entidade legal, verificado no serviço',
  'GET /api/v1/finance/batches':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'GET /api/v1/finance/batches/:id':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'GET /api/v1/finance/batches/options':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'GET /api/v1/finance/batches/:id/candidates':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/instructions':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/instructions/:titleId/remove':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/submit':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/approve':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço (aprovar exige outra pessoa)',
  'POST /api/v1/finance/batches/:id/reject':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/cancel':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço',
  'POST /api/v1/finance/batches/:id/execute':
    'âmbito RBAC de finance.batches.read/manage/approve/execute por entidade legal, verificado no serviço (executar exige outra pessoa)',
  'GET /api/v1/sales/reports/options':
    'âmbito RBAC de sales.reports.read por entidade legal, verificado no serviço',
  'GET /api/v1/sales/reports/:kind':
    'âmbito RBAC de sales.reports.read por entidade legal, verificado no serviço (exportações auditadas)',
  'GET /api/v1/sales/integration/settlements':
    'âmbito RBAC de sales.integration.read/manage por entidade legal, verificado no serviço (eventos idempotentes; liquidações para as finanças)',
  'GET /api/v1/sales/segments':
    'segmentos de clientes: só configuração; ler com sales.customers.* ou sales.settings, verificado no serviço',
  'GET /api/v1/procurement/tolerances':
    'tolerâncias da conferência da empresa: só valores de configuração, sem dados de documentos; alterar exige procurement.settings',
  'GET /api/v1/procurement/rfqs':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/rfqs/options':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/rfqs/:id':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'PUT /api/v1/procurement/rfqs/:id':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/invitations':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/issue':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/amend':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/quotes':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/open':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfqs/:id/cancel':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'DELETE /api/v1/procurement/rfq-invitations/:id':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-invitations/:id/decline':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'POST /api/v1/procurement/rfq-quotes/:id/withdraw':
    'âmbito RBAC de procurement.rfqs.read/manage por entidade legal, verificado no serviço',
  'GET /api/v1/procurement/requisitions':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'GET /api/v1/procurement/requisitions/options':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'GET /api/v1/procurement/requisitions/demand':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'GET /api/v1/procurement/requisitions/:id':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'PUT /api/v1/procurement/requisitions/:id':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/submit':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/approve':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/reject':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/cancel':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/close':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'POST /api/v1/procurement/requisitions/:id/copy':
    'âmbito RBAC de procurement.requisitions.request/approve (departamento, filial, entidade) e .process (entidade, filial), verificado no serviço',
  'GET /api/v1/procurement/approval-levels':
    'leitura com qualquer permissão de compras, verificada no serviço',
  'GET /api/v1/inventory/requisitions':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'GET /api/v1/inventory/requisitions/options':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'GET /api/v1/inventory/requisitions/:id':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'PUT /api/v1/inventory/requisitions/:id':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/submit':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/approve':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/reject':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/pick':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/issue':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/release':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'POST /api/v1/inventory/requisitions/:id/cancel':
    'âmbito RBAC de inventory.requisitions.request / .approve sobre o departamento (ou só as próprias) e de inventory.requisitions.fulfil sobre o armazém com acesso de operação, verificados no serviço',
  'GET /api/v1/inventory/reservations':
    'reservas activas derivadas dos movimentos, limitadas aos armazéns que o membro pode consultar, filtradas no serviço',
  'GET /api/v1/inventory/warehouses':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/warehouses/candidates':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/inventory/warehouses/:id':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'POST /api/v1/inventory/warehouses':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'PATCH /api/v1/inventory/warehouses/:id':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'POST /api/v1/inventory/warehouses/:id/locations':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'PATCH /api/v1/inventory/warehouse-locations/:id':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'PUT /api/v1/inventory/warehouses/:id/access':
    'âmbito RBAC de inventory.read / inventory.warehouses.manage sobre a entidade legal ou filial do armazém e lista de acesso dos restritos, verificados no serviço',
  'GET /api/v1/hr/payroll/periods':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'GET /api/v1/hr/payroll/runs':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'GET /api/v1/hr/payroll/runs/:id':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'GET /api/v1/hr/payroll/runs/:id/results/:resultId':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'PUT /api/v1/hr/payroll/runs/:id/inputs':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/exclusions':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/calculate':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/submit':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/decision':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/close':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'POST /api/v1/hr/payroll/runs/:id/cancel':
    'âmbito RBAC de hr.payroll.* sobre a entidade legal do lote verificado no serviço (segregação na aprovação)',
  'GET /api/v1/hr/employees/:id/loans':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/employees/:id/loans':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/hr/loans':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/hr/loans/:id':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'PATCH /api/v1/hr/loans/:id':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/loans/:id/submit':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/loans/:id/decision':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/loans/:id/cancel':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/loans/:id/installments/:installmentId/payment':
    'âmbito RBAC de hr.loans.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/hr/employees/:id/compensation':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/employees/:id/compensation/proposals':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/hr/compensation/proposals':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/hr/compensation/proposals/:id':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'PATCH /api/v1/hr/compensation/proposals/:id':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/compensation/proposals/:id/submit':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/compensation/proposals/:id/decision':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'POST /api/v1/hr/compensation/proposals/:id/cancel':
    'âmbito RBAC de hr.compensation.* sobre a colocação do colaborador verificado no serviço (segregação na decisão)',
  'GET /api/v1/me/preferences/:key': 'preferências de interface do próprio membro',
  'PUT /api/v1/me/preferences/:key': 'preferências de interface do próprio membro',
  'GET /api/v1/dashboard': 'cada secção exige a permissão e a funcionalidade do módulo dono',
  'GET /api/v1/search': 'cada fonte exige a permissão e a funcionalidade do módulo dono',
  'GET /api/v1/approvals/requests': 'approvals.read vê tudo; os outros só os seus',
  'GET /api/v1/approvals/requests/:id': 'requerente, aprovador ou approvals.read',
  'POST /api/v1/approvals/requests/:id/decisions': 'aprovador da etapa ou delegado',
  'POST /api/v1/approvals/requests/:id/cancel': 'requerente ou approvals.manage',
  'GET /api/v1/approvals/delegations': 'as próprias; todas com approvals.manage',
  'POST /api/v1/approvals/delegations': 'delega as próprias aprovações',
  'POST /api/v1/approvals/delegations/:id/revoke': 'quem delegou ou approvals.manage',
  'GET /api/v1/attachments': 'herda a leitura do registo',
  'POST /api/v1/attachments': 'herda a escrita do registo',
  'GET /api/v1/attachments/:id/content': 'herda a leitura do registo',
  'DELETE /api/v1/attachments/:id': 'herda a escrita do registo',
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : []
  })
}

test.group('rotas | protecção declarada', () => {
  test('cada rota é pública por lista, de conta, de plataforma ou de empresa com autorização', ({
    assert,
  }) => {
    const all = routes()
    assert.isAbove(all.length, 50)
    const problems: string[] = []
    const seen = new Set(all.map(key))
    for (const r of all) {
      const k = key(r)
      if (!r.pattern.startsWith('/api/v1/')) problems.push(`${k}: fora de /api/v1`)
      if (PUBLIC.has(k)) {
        if (['auth', 'tenant', 'can', 'platformAdmin'].some((n) => has(r, n)))
          problems.push(`${k}: pública mas com middleware de sessão ou autorização`)
        continue
      }
      if (!has(r, 'auth')) {
        problems.push(`${k}: sem sessão (auth) e não está na lista pública`)
        continue
      }
      if (ACCOUNT.has(k)) continue
      if (r.pattern.startsWith('/api/v1/platform/')) {
        if (!has(r, 'platformAdmin')) problems.push(`${k}: plataforma sem platformAdmin`)
        if (has(r, 'tenant')) problems.push(`${k}: plataforma com contexto de empresa`)
        continue
      }
      if (!has(r, 'tenant')) {
        problems.push(`${k}: sem contexto de empresa (tenant)`)
        continue
      }
      if (!has(r, 'can') && !SELF_AUTHORIZED[k])
        problems.push(`${k}: rota de empresa sem can() nem justificação`)
    }
    for (const k of [...PUBLIC, ...ACCOUNT, ...Object.keys(SELF_AUTHORIZED)])
      if (!seen.has(k)) problems.push(`${k}: entrada de lista que já não existe`)
    assert.deepEqual(problems, [])
  })

  test('permissões e funcionalidades das rotas existem; nenhuma permissão fica sem uso', ({
    assert,
  }) => {
    const codes = new Set(PERMISSIONS.map((p) => p.code))
    const features = new Set(FEATURES.map((f) => f.code))
    const problems: string[] = []
    const usedByRoutes = new Set<string>()
    for (const r of routes()) {
      for (const a of argsOf(r, 'can')) {
        usedByRoutes.add(a.permission)
        if (!codes.has(a.permission))
          problems.push(`${key(r)}: permissão desconhecida ${a.permission}`)
      }
      for (const a of argsOf(r, 'entitled'))
        if (!features.has(a.feature))
          problems.push(`${key(r)}: funcionalidade desconhecida ${a.feature}`)
    }
    // Permissões verificadas dentro dos casos de uso contam como usadas.
    const modules = join(import.meta.dirname, '..', '..', 'app', 'modules')
    const source = sourceFiles(modules)
      .filter((f) => !f.endsWith('permissions.ts'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n')
    for (const code of codes)
      if (!usedByRoutes.has(code) && !source.includes(`'${code}'`))
        problems.push(`permissão sem uso: ${code}`)
    assert.deepEqual(problems, [])
  })
})

test.group('rotas | negar por omissão', (group) => {
  group.each.setup(() => cleanDatabase())

  test('um membro sem perfis recebe 403 em todas as rotas com can(); quem não é da plataforma também', async ({
    client,
    assert,
  }) => {
    const { tenant, admin } = await tenantWithAdmin()
    const adminSession = await signIn(client, admin.email, tenant.id)
    const member = await memberWithRoles(client, adminSession, [])
    const fakeId = '00000000-0000-4000-8000-000000000000'
    const url = (pattern: string) =>
      pattern
        .replace(':kind', 'legal-entities')
        .replace(':feature', 'organization')
        .replace(/:[a-zA-Z]+/g, fakeId)
    const call = (s: typeof adminSession, r: RouteInfo) => {
      const c = as(client, s)
      const target = url(r.pattern)
      switch (r.method) {
        case 'GET':
          return c.get(target)
        case 'POST':
          return c.post(target, {})
        case 'PUT':
          return c.put(target, {})
        case 'PATCH':
          return c.patch(target, {})
        default:
          return c.delete(target)
      }
    }
    const failures: string[] = []
    const guarded = routes().filter((r) => has(r, 'can'))
    for (const r of guarded) {
      const response = await call(member.session, r)
      if (response.status() !== 403) failures.push(`${key(r)} → ${response.status()}`)
    }
    const outsider = await createUser()
    const outsiderSession = await signIn(client, outsider.email, tenant.id)
    for (const r of routes().filter((x) => has(x, 'platformAdmin'))) {
      const response = await call(adminSession, r)
      const other = await call(outsiderSession, r)
      if (response.status() !== 403 || other.status() !== 403)
        failures.push(`${key(r)} → ${response.status()}/${other.status()}`)
    }
    assert.isAbove(guarded.length, 20)
    assert.deepEqual(failures, [])
  })
})
