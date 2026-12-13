import logger from '@adonisjs/core/services/logger'
import { createHash, randomUUID } from 'node:crypto'
import { isUuid } from '#shared/db/sql'
import { ApiError } from '#shared/http/api_error'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { effectivePermissions } from '#modules/rbac/index'
import { assertEntitled, assertWithinQuota } from '#modules/subscription/index'
import { audit } from '#modules/audit/index'
import { canViewRequest } from '#modules/approvals/index'
import { ORGANIZATION_ENTITY_TYPES, organizationRecordExists } from '#modules/organization/index'
import {
  certificateAccess,
  disciplinaryCaseAccess,
  terminationAccess,
  employeeAccess,
  leaveRequestAccess,
} from '#modules/hr/index'
import {
  extensionOf,
  FILE_TYPES,
  MAX_FILE_BYTES,
  safeFileName,
} from '#modules/attachments/domain/files'
import { LocalStorage } from '#modules/attachments/infrastructure/local_storage'
import { productExists } from '#modules/inventory/index'
import {
  purchaseContractAccess,
  purchaseCreditNoteAccess,
  purchaseInvoiceAccess,
  purchaseOrderAccess,
  purchaseReceiptAccess,
  purchaseReturnAccess,
  rfqAccess,
  supplierExists,
} from '#modules/procurement/index'
import {
  customerAccess,
  invoiceAccess,
  orderAccess,
  quoteAccess,
  noteAccess,
  recurringAccess,
  receiptAccess,
} from '#modules/sales/index'

/**
 * Política de acesso por tipo de registo: o anexo herda a autorização (e a funcionalidade contratada) do registo a que
 * pertence. `access` devolve `null` se o registo não existe ou não é visível (404), senão se pode ler e/ou escrever.
 */
interface SubjectPolicy {
  /** Funcionalidade contratada exigida (`null`: núcleo, sempre disponível). */
  feature: string | null
  access: (scope: TenantScope, id: string) => Promise<{ read: boolean; write: boolean } | null>
}

function policies(): Record<string, SubjectPolicy> {
  const map: Record<string, SubjectPolicy> = {
    approval_request: {
      feature: 'approvals',
      access: async (scope, id) => {
        const request = await canViewRequest(scope, id)
        if (!request) return null
        const own = request.requestedBy.membershipId === scope.context.membershipId
        const manager = (await effectivePermissions(scope)).tenant.has('approvals.manage')
        return { read: true, write: (own && request.status === 'PENDING') || manager }
      },
    },
  }
  // Documentos do perfil da empresa (o assunto é o próprio tenant).
  map.tenant_profile = {
    feature: null,
    access: async (scope, id) => {
      if (id !== scope.context.tenantId) return null
      const held = (await effectivePermissions(scope)).tenant
      if (!held.has('settings.read')) return null
      return { read: true, write: held.has('settings.manage') }
    },
  }
  // Comprovativos de contas bancárias (ex.: declaração do banco).
  map.bank_account = {
    feature: null,
    access: async (scope, id) => {
      const held = (await effectivePermissions(scope)).tenant
      if (!held.has('bank_accounts.read')) return null
      const r = await scope.trx.rawQuery(
        'select 1 from bank_accounts where tenant_id = ? and id = ?',
        [scope.context.tenantId, id]
      )
      if (r.rows.length === 0) return null
      return { read: true, write: held.has('bank_accounts.manage') }
    },
  }
  // Documentos de suporte de lançamentos: acrescentam-se até à contabilização; depois ficam só para consulta.
  map.journal_entry = {
    feature: 'accounting',
    access: async (scope, id) => {
      const held = (await effectivePermissions(scope)).tenant
      if (!held.has('accounting.read')) return null
      const r = await scope.trx.rawQuery(
        'select status from journal_entries where tenant_id = ? and id = ?',
        [scope.context.tenantId, id]
      )
      const entry = r.rows[0] as { status: string } | undefined
      if (!entry) return null
      return { read: true, write: held.has('accounting.create') && entry.status !== 'POSTED' }
    },
  }
  // Documentos do colaborador (BI, contrato, certificados): dados pessoais, seguem `hr.sensitive` no âmbito.
  map.employee = {
    feature: 'hr',
    access: (scope, id) => employeeAccess(scope, id, 'sensitive'),
  }
  // Justificativos de ausências (ex.: atestado médico): os confidenciais só para o próprio e `hr.sensitive`.
  map.leave_request = {
    feature: 'hr',
    access: (scope, id) => leaveRequestAccess(scope, id),
  }
  // Certificados de formação: o mesmo acesso da formação do colaborador.
  map.employee_certificate = {
    feature: 'hr',
    access: (scope, id) => certificateAccess(scope, id),
  }
  // Documentos de processos disciplinares (acesso restrito; encerrado, só leitura).
  map.disciplinary_case = {
    feature: 'hr',
    access: (scope, id) => disciplinaryCaseAccess(scope, id),
  }
  // Documentos da cessação (carta de denúncia, acordo, declarações): o mesmo acesso do processo.
  map.employee_termination = {
    feature: 'hr',
    access: (scope, id) => terminationAccess(scope, id),
  }
  // Imagens e fichas técnicas do produto: ler com `inventory.read`, acrescentar com `inventory.products.manage`.
  map.product = {
    feature: 'inventory',
    access: async (scope, id) => {
      const held = (await effectivePermissions(scope)).tenant
      if (!held.has('inventory.read') || !(await productExists(scope, id))) return null
      return { read: true, write: held.has('inventory.products.manage') }
    },
  }
  // Documentos do fornecedor (certidões, alvarás…): ler com qualquer permissão de fornecedores; acrescentar com `.manage`.
  map.supplier = {
    feature: 'procurement',
    access: async (scope, id) => {
      const held = (await effectivePermissions(scope)).tenant
      const manage = held.has('procurement.suppliers.manage')
      const read =
        manage ||
        held.has('procurement.suppliers.read') ||
        held.has('procurement.suppliers.approve')
      if (!read || !(await supplierExists(scope, id))) return null
      return { read: true, write: manage }
    },
  }
  // Documentos do pedido de cotação (especificações, propostas digitalizadas): o âmbito do pedido por entidade.
  map.rfq = {
    feature: 'procurement',
    access: (scope, id) => rfqAccess(scope, id),
  }
  // Documentos da ordem de compra (confirmação do fornecedor, condições): o âmbito da ordem por entidade.
  map.purchase_order = {
    feature: 'procurement',
    access: (scope, id) => purchaseOrderAccess(scope, id),
  }
  // Documentos do contrato (contrato assinado, adendas): o âmbito do contrato por entidade.
  map.purchase_contract = {
    feature: 'procurement',
    access: (scope, id) => purchaseContractAccess(scope, id),
  }
  // Documentos da recepção (guia do fornecedor, fotografias da conferência): o âmbito da recepção por entidade.
  map.purchase_receipt = {
    feature: 'procurement',
    access: (scope, id) => purchaseReceiptAccess(scope, id),
  }
  // Factura do fornecedor (o PDF/digitalização): o âmbito da factura por entidade.
  map.purchase_invoice = {
    feature: 'procurement',
    access: (scope, id) => purchaseInvoiceAccess(scope, id),
  }
  // Evidências da não conformidade (fotografias, relatório de inspecção): juntam-se só no rascunho da devolução.
  map.purchase_return = {
    feature: 'procurement',
    access: (scope, id) => purchaseReturnAccess(scope, id),
  }
  // Nota de crédito do fornecedor (o PDF/digitalização): o âmbito da nota por entidade.
  map.purchase_credit_note = {
    feature: 'procurement',
    access: (scope, id) => purchaseCreditNoteAccess(scope, id),
  }
  // Documentos do cliente (contratos, certidões): quem lê clientes vê; quem os gere carrega.
  map.customer = {
    feature: 'sales',
    access: (scope, id) => customerAccess(scope, id),
  }
  // Orçamento (proposta assinada, pedido do cliente): o âmbito do orçamento.
  map.sales_quote = {
    feature: 'sales',
    access: (scope, id) => quoteAccess(scope, id),
  }
  // Encomenda de venda (nota de encomenda do cliente, comprovativos de entrega): o âmbito da encomenda.
  map.sales_order = {
    feature: 'sales',
    access: (scope, id) => orderAccess(scope, id),
  }
  // Factura de venda (comprovativos, correspondência com o cliente): o âmbito da factura.
  map.sales_invoice = {
    feature: 'sales',
    access: (scope, id) => invoiceAccess(scope, id),
  }
  // Recebimento de cliente (comprovativo de transferência ou depósito): o âmbito do recebimento.
  map.sales_receipt = {
    feature: 'sales',
    access: (scope, id) => receiptAccess(scope, id),
  }
  // Nota de crédito/débito (evidência da devolução, correspondência): o âmbito da nota.
  map.sales_note = {
    feature: 'sales',
    access: (scope, id) => noteAccess(scope, id),
  }
  // Contrato recorrente (contrato assinado, condições): o âmbito do contrato.
  map.sales_recurring_contract = {
    feature: 'sales',
    access: (scope, id) => recurringAccess(scope, id),
  }
  for (const type of Object.values(ORGANIZATION_ENTITY_TYPES)) {
    map[type] = {
      feature: 'organization',
      access: async (scope, id) => {
        const held = (await effectivePermissions(scope)).tenant
        if (!held.has('organization.read')) return null
        if (!(await organizationRecordExists(scope, type, id))) return null
        return { read: true, write: held.has('organization.manage') }
      },
    }
  }
  return map
}

export const ATTACHMENT_SUBJECT_TYPES = () => Object.keys(policies())

export interface AttachmentView {
  id: string
  subjectType: string
  subjectId: string
  fileName: string
  contentType: string
  sizeBytes: number
  sha256: string
  createdAt: string
  createdBy: { userId: string; fullName: string | null } | null
}

const toView = (r: any): AttachmentView => ({
  id: r.id,
  subjectType: r.subject_type,
  subjectId: r.subject_id,
  fileName: r.file_name,
  contentType: r.content_type,
  sizeBytes: Number(r.size_bytes),
  sha256: r.sha256,
  createdAt: new Date(r.created_at).toISOString(),
  createdBy: r.created_by ? { userId: r.created_by, fullName: r.full_name } : null,
})

const SELECT = `select a.id, a.subject_type, a.subject_id, a.file_name, a.content_type, a.size_bytes, a.sha256,
                       a.storage_key, a.status, a.created_at, a.created_by, u.full_name
                  from attachments a left join users u on u.id = a.created_by`

const storage = new LocalStorage()

async function authorize(
  scope: TenantScope,
  subjectType: string,
  subjectId: string,
  need: 'read' | 'write'
) {
  const policy = policies()[subjectType]
  if (!policy) throw ApiError.notFound()
  if (policy.feature) await assertEntitled(scope.context.tenantId, policy.feature)
  const access = await policy.access(scope, subjectId)
  if (!access) throw ApiError.notFound()
  if (!access[need]) throw ApiError.forbidden()
}

async function findActive(scope: TenantScope, id: string) {
  const result = await scope.trx.rawQuery(
    `${SELECT} where a.tenant_id = ? and a.id = ? and a.status = 'ACTIVE'`,
    [scope.context.tenantId, id]
  )
  return (result.rows[0] as any) ?? null
}

export class AttachmentService {
  list(context: TenantContext, subjectType: string, subjectId: string) {
    return runInTenant(context, async (scope) => {
      await authorize(scope, subjectType, subjectId, 'read')
      const result = await scope.trx.rawQuery(
        `${SELECT} where a.tenant_id = ? and a.subject_type = ? and a.subject_id = ? and a.status = 'ACTIVE'
          order by a.created_at desc, a.id`,
        [context.tenantId, subjectType, subjectId]
      )
      return (result.rows as any[]).map(toView)
    })
  }

  /** Valida o ficheiro (tamanho, extensão e assinatura), grava-o e regista os metadados; tudo ou nada. */
  async upload(
    context: TenantContext,
    input: { subjectType: string; subjectId: string; clientName: string; content: Buffer }
  ): Promise<AttachmentView> {
    const fileName = safeFileName(input.clientName)
    const type = FILE_TYPES[extensionOf(fileName)]
    if (input.content.length === 0)
      throw ApiError.validation([
        { path: 'file', code: 'EMPTY', message: 'O ficheiro está vazio.' },
      ])
    if (input.content.length > MAX_FILE_BYTES)
      throw ApiError.validation([
        { path: 'file', code: 'TOO_LARGE', message: 'Máximo de 10 MB por ficheiro.' },
      ])
    if (!type)
      throw ApiError.validation([
        {
          path: 'file',
          code: 'TYPE_NOT_ALLOWED',
          message: `Tipos aceites: ${Object.keys(FILE_TYPES).join(', ')}.`,
        },
      ])
    if (!type.matches(input.content.subarray(0, 4096)))
      throw ApiError.validation([
        {
          path: 'file',
          code: 'CONTENT_MISMATCH',
          message: 'O conteúdo não corresponde à extensão do ficheiro.',
        },
      ])
    const id = randomUUID()
    const key = storage.keyFor(context.tenantId, id)
    const sha256 = createHash('sha256').update(input.content).digest('hex')
    let written = false
    try {
      return await runInTenant(context, async (scope) => {
        await authorize(scope, input.subjectType, input.subjectId, 'write')
        await assertWithinQuota(
          scope.trx,
          context.tenantId,
          'attachments.storage_mb',
          async () => {
            const r = await scope.trx.rawQuery(
              `select coalesce(sum(size_bytes), 0)::bigint as used from attachments where tenant_id = ? and status = 'ACTIVE'`,
              [context.tenantId]
            )
            return Number((r.rows[0] as { used: string }).used)
          },
          input.content.length,
          1024 * 1024
        )
        await scope.trx.rawQuery(
          `insert into attachments (id, tenant_id, created_by, updated_by, subject_type, subject_id, file_name,
                                    content_type, size_bytes, sha256, storage_key)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            context.tenantId,
            context.userId,
            context.userId,
            input.subjectType,
            input.subjectId,
            fileName,
            type.contentType,
            input.content.length,
            sha256,
            key,
          ]
        )
        await audit(scope, {
          action: 'attachment.uploaded',
          entityType: 'attachment',
          entityId: id,
          metadata: {
            subjectType: input.subjectType,
            subjectId: input.subjectId,
            fileName,
            sizeBytes: input.content.length,
            sha256,
          },
        })
        // Último passo antes do commit: se a gravação falhar, a transacção volta atrás.
        await storage.put(key, input.content)
        written = true
        return toView(await findActive(scope, id))
      })
    } catch (error) {
      if (written) await storage.remove(key)
      throw error
    }
  }

  /** Conteúdo para descarga, depois de verificar o acesso ao registo; a descarga fica auditada. */
  download(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const row = await findActive(scope, id)
      if (!row) throw ApiError.notFound()
      await authorize(scope, row.subject_type, row.subject_id, 'read')
      const content = await readStored(scope, row)
      if (createHash('sha256').update(content).digest('hex') !== row.sha256) {
        logger.error(
          {
            event: 'attachment.integrity_error',
            attachmentId: row.id,
            tenantId: scope.context.tenantId,
          },
          'Anexo com conteúdo diferente do registado'
        )
        throw new ApiError(
          500,
          'INTEGRITY_ERROR',
          'O ficheiro guardado não corresponde ao registado.'
        )
      }
      await audit(scope, {
        action: 'attachment.downloaded',
        entityType: 'attachment',
        entityId: id,
        metadata: { subjectType: row.subject_type, subjectId: row.subject_id },
      })
      return { view: toView(row), content }
    })
  }

  remove(context: TenantContext, id: string) {
    return runInTenant(context, async (scope) => {
      const row = await findActive(scope, id)
      if (!row) throw ApiError.notFound()
      await authorize(scope, row.subject_type, row.subject_id, 'write')
      await scope.trx.rawQuery(
        `update attachments set status = 'DELETED', deleted_at = now(), deleted_by = ?, updated_by = ?, updated_at = now(),
                version = version + 1 where tenant_id = ? and id = ?`,
        [context.userId, context.userId, context.tenantId, id]
      )
      await audit(scope, {
        action: 'attachment.deleted',
        entityType: 'attachment',
        entityId: id,
        metadata: {
          subjectType: row.subject_type,
          subjectId: row.subject_id,
          fileName: row.file_name,
        },
      })
    })
  }
}

/** Espaço ocupado pelos anexos activos da empresa, em bytes (para o painel). */
export async function storageUsedBytes(scope: TenantScope) {
  const r = await scope.trx.rawQuery(
    `select coalesce(sum(size_bytes), 0)::bigint as used from attachments where tenant_id = ? and status = 'ACTIVE'`,
    [scope.context.tenantId]
  )
  return Number((r.rows[0] as { used: string }).used)
}

/**
 * Conteúdo de um anexo activo da empresa (contrato interno, sem verificação de permissões: quem chama já decidiu, p.
 * ex. o logótipo da empresa nos documentos). Null se não existir, estiver removido ou o ficheiro faltar.
 */
/**
 * Conteúdo guardado de um anexo activo. O registo existe; se o ficheiro não estiver neste servidor (armazenamento não
 * partilhado entre instâncias, cópia perdida) ou não se conseguir ler, é uma falha do armazenamento: 503 explícito e
 * registo para quem opera, nunca "inexistente" nem detalhes internos (caminhos, códigos do sistema).
 */
async function readStored(scope: TenantScope, row: any): Promise<Buffer> {
  let content: Buffer | null
  try {
    content = await storage.get(row.storage_key)
  } catch (error) {
    logger.error(
      {
        err: error,
        event: 'attachment.storage_error',
        attachmentId: row.id,
        tenantId: scope.context.tenantId,
      },
      'Armazenamento de anexos ilegível'
    )
    throw new ApiError(
      503,
      'ATTACHMENT_STORAGE_UNAVAILABLE',
      'O armazenamento de anexos não está disponível. Tente mais tarde ou contacte o suporte.'
    )
  }
  if (!content) {
    logger.error(
      { event: 'attachment.unavailable', attachmentId: row.id, tenantId: scope.context.tenantId },
      'Anexo registado sem ficheiro neste servidor (armazenamento partilhado?)'
    )
    throw new ApiError(
      503,
      'ATTACHMENT_UNAVAILABLE',
      'O ficheiro deste anexo não está disponível neste momento. Contacte o suporte.'
    )
  }
  return content
}

export async function attachmentContent(scope: TenantScope, id: string) {
  if (!isUuid(id)) return null
  const r = (
    await scope.trx.rawQuery(
      `select content_type, storage_key from attachments where tenant_id = ? and id = ? and status = 'ACTIVE'`,
      [scope.context.tenantId, id]
    )
  ).rows[0] as { content_type: string; storage_key: string } | undefined
  if (!r) return null
  const content = await storage.get(r.storage_key).catch(() => null)
  if (!content)
    logger.error(
      { event: 'attachment.unavailable', attachmentId: id, tenantId: scope.context.tenantId },
      'Anexo registado sem ficheiro legível neste servidor'
    )
  return content ? { contentType: r.content_type, content } : null
}
