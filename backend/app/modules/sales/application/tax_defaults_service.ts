import { ApiError, type ErrorDetail } from '#shared/http/api_error'
import { isUuid } from '#shared/db/sql'
import { runInTenant, type TenantContext, type TenantScope } from '#modules/tenancy/index'
import { audit } from '#modules/audit/index'
import { effectivePermissions, permissionScope } from '#modules/rbac/index'
import { type DefaultCode, suggestedCodes } from '#modules/sales/domain/tax_defaults'

/*
 * Impostos por omissão dos artigos e sugestão para as linhas. Ver e alterar os do artigo: `sales.fiscal.*`; pedir a
 * sugestão: quem gere facturas da entidade emitente.
 */

const UUID_LIMIT = 500

async function productRow(scope: TenantScope, id: string) {
  const p = isUuid(id)
    ? (
        await scope.trx.rawQuery(`select id from products where tenant_id = ? and id = ?`, [
          scope.context.tenantId,
          id,
        ])
      ).rows[0]
    : null
  if (!p) throw ApiError.notFound()
}

async function access(scope: TenantScope) {
  const held = (await effectivePermissions(scope)).tenant
  const manage = held.has('sales.fiscal.manage')
  return {
    read: manage || held.has('sales.fiscal.confirm') || held.has('sales.fiscal.read'),
    manage,
  }
}

/** Códigos por omissão de cada artigo (só os artigos que os têm). */
export async function productTaxDefaults(scope: TenantScope, productIds: string[]) {
  const out = new Map<string, DefaultCode[]>()
  if (!productIds.length) return out
  const rows = (
    await scope.trx.rawQuery(
      `select p.product_id, c.id, c.kind, c.country_code, c.status from sales_product_taxes p
         join tax_codes c on c.tenant_id = p.tenant_id and c.id = any(p.tax_code_ids)
        where p.tenant_id = ? and p.product_id = any(?::uuid[]) order by c.kind, c.code`,
      [scope.context.tenantId, productIds]
    )
  ).rows as any[]
  for (const r of rows) {
    const list = out.get(r.product_id) ?? []
    list.push({
      id: r.id,
      kind: r.kind,
      countryCode: String(r.country_code).trim(),
      active: r.status === 'ACTIVE',
    })
    out.set(r.product_id, list)
  }
  return out
}

export async function customerWithholds(scope: TenantScope, customerId: string) {
  const c = (
    await scope.trx.rawQuery(`select withholds_tax from customers where tenant_id = ? and id = ?`, [
      scope.context.tenantId,
      customerId,
    ])
  ).rows[0] as any
  if (!c) throw ApiError.notFound()
  return !!c.withholds_tax
}

async function view(scope: TenantScope, productId: string, canManage: boolean) {
  const row = (
    await scope.trx.rawQuery(
      `select tax_code_ids, version from sales_product_taxes where tenant_id = ? and product_id = ?`,
      [scope.context.tenantId, productId]
    )
  ).rows[0] as any
  const options = (
    await scope.trx.rawQuery(
      `select id, code, name, kind, country_code, status from tax_codes where tenant_id = ?
        order by country_code, kind, code`,
      [scope.context.tenantId]
    )
  ).rows as any[]
  const selected: string[] = row?.tax_code_ids ?? []
  return {
    productId,
    version: row ? Number(row.version) : 0,
    taxCodeIds: selected,
    options: options
      .filter((o) => o.status === 'ACTIVE' || selected.includes(o.id))
      .map((o) => ({
        id: o.id as string,
        code: o.code as string,
        name: o.name as string,
        kind: o.kind as 'TAX' | 'WITHHOLDING',
        countryCode: String(o.country_code).trim(),
      })),
    canManage,
  }
}

export class TaxDefaultsService {
  product(context: TenantContext, productId: string) {
    return runInTenant(context, async (scope) => {
      const a = await access(scope)
      if (!a.read)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode consultar a configuração fiscal.')
      await productRow(scope, productId)
      return view(scope, productId, a.manage)
    })
  }

  setProduct(context: TenantContext, productId: string, input: Record<string, unknown>) {
    return runInTenant(context, async (scope) => {
      const a = await access(scope)
      if (!a.manage)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não pode gerir a configuração fiscal.')
      await productRow(scope, productId)
      const t = context.tenantId
      const ids = Array.isArray(input.taxCodeIds) ? [...new Set(input.taxCodeIds)] : null
      if (!ids || ids.length > 5 || ids.some((x) => typeof x !== 'string' || !isUuid(x)))
        throw ApiError.validation([
          { path: 'taxCodeIds', code: 'INVALID', message: 'Até 5 impostos ou retenções.' },
        ])
      // O bloqueio do artigo serializa duas gravações em simultâneo.
      await scope.trx.rawQuery(`select pg_advisory_xact_lock(hashtext(?))`, [
        `sales_product_taxes:${t}:${productId}`,
      ])
      const cur = (
        await scope.trx.rawQuery(
          `select tax_code_ids, version from sales_product_taxes where tenant_id = ? and product_id = ?`,
          [t, productId]
        )
      ).rows[0] as any
      const version = cur ? Number(cur.version) : 0
      if (Number(input.expectedVersion) !== version) throw ApiError.versionConflict(version)
      const before: string[] = cur?.tax_code_ids ?? []
      const added = (ids as string[]).filter((id) => !before.includes(id))
      const issues: ErrorDetail[] = []
      if (added.length) {
        const found = (
          await scope.trx.rawQuery(
            `select id from tax_codes where tenant_id = ? and status = 'ACTIVE' and id = any(?::uuid[])`,
            [t, added]
          )
        ).rows.length
        if (found !== added.length)
          issues.push({
            path: 'taxCodeIds',
            code: 'NOT_FOUND',
            message: 'Imposto inexistente ou inactivo.',
          })
      }
      if (issues.length) throw ApiError.validation(issues)
      await scope.trx.rawQuery(
        `insert into sales_product_taxes (tenant_id, product_id, tax_code_ids, created_by, updated_by)
         values (?, ?, ?::uuid[], ?, ?)
         on conflict (tenant_id, product_id) do update set tax_code_ids = excluded.tax_code_ids,
           updated_by = excluded.updated_by, updated_at = now(), version = sales_product_taxes.version + 1`,
        [t, productId, `{${ids.join(',')}}`, context.userId, context.userId]
      )
      await audit(scope, {
        action: 'sales_product_taxes.updated',
        entityType: 'product',
        entityId: productId,
        changes: { taxCodeIds: { from: before, to: ids } },
      })
      return view(scope, productId, true)
    })
  }

  suggest(
    context: TenantContext,
    f: { legalEntityId: string; customerId: string; productIds: string }
  ) {
    return runInTenant(context, async (scope) => {
      const manage = await permissionScope(scope, 'sales.invoices.manage')
      if (!manage.tenant && !manage.legalEntityIds.size)
        throw ApiError.forbidden('OUT_OF_SCOPE', 'Não gere facturas.')
      const le =
        manage.tenant || manage.legalEntityIds.has(f.legalEntityId)
          ? (
              await scope.trx.rawQuery(
                `select country_code from legal_entities where tenant_id = ? and id = ?`,
                [context.tenantId, f.legalEntityId]
              )
            ).rows[0]
          : null
      if (!le) throw ApiError.notFound()
      const ids = [...new Set(f.productIds.split(',').filter((x) => isUuid(x)))].slice(
        0,
        UUID_LIMIT
      )
      const withholds = await customerWithholds(scope, f.customerId)
      const defaults = await productTaxDefaults(scope, ids)
      const country = String((le as any).country_code).trim()
      return ids.map((productId) => ({
        productId,
        taxCodeIds: suggestedCodes(defaults.get(productId) ?? [], country, withholds),
      }))
    })
  }
}
