import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Sincroniza a carteira de títulos (11.2) de todas as empresas com a funcionalidade de finanças: cria o título de cada
 * documento de origem validado ainda sem título e actualiza ajustes e liquidado. Idempotente; é o que o agendador corre.
 * Corre no contexto de um administrador de cada empresa (auditoria e RLS).
 */
export default class FinanceSyncTitles extends BaseCommand {
  static commandName = 'finance:sync-titles'
  static description =
    'Sincroniza a carteira de títulos das Finanças com as origens (vendas, compras, salários)'
  static options: CommandOptions = { startApp: true }

  async run() {
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { runInTenant } = await import('#modules/tenancy/index')
    const { syncTitles } = await import('#modules/finance/index')
    const tenants = (
      await db.connection('owner').rawQuery(
        `select distinct on (m.tenant_id) m.tenant_id, m.id as membership_id, m.user_id
           from tenant_memberships m
           join membership_roles mr on mr.tenant_id = m.tenant_id and mr.membership_id = m.id
           join roles r on r.tenant_id = mr.tenant_id and r.id = mr.role_id and r.code = 'tenant_admin'
          where m.status = 'ACTIVE' order by m.tenant_id, m.created_at`
      )
    ).rows as { tenant_id: string; membership_id: string; user_id: string }[]
    let created = 0
    let updated = 0
    for (const t of tenants) {
      const r = await runInTenant(
        {
          tenantId: t.tenant_id,
          userId: t.user_id,
          membershipId: t.membership_id,
          requestId: `finance-sync-${Date.now()}`,
        },
        async (scope) => {
          const les = (
            (
              await scope.trx.rawQuery(`select id from legal_entities where tenant_id = ?`, [
                t.tenant_id,
              ])
            ).rows as any[]
          ).map((x) => x.id as string)
          return syncTitles(scope, les)
        }
      )
      created += r.created
      updated += r.updated
    }
    this.logger.success(
      `Carteira de títulos: ${created} criado(s), ${updated} actualizado(s) em ${tenants.length} empresa(s).`
    )
  }
}
