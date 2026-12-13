import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { as, cleanDatabase, signIn, tenantWithAdmin } from '#tests/support/fixtures'

/*
 * Paginação com valores repetidos na chave de ordenação: linhas criadas na mesma transacção têm o mesmo created_at
 * (now() é fixo na transacção). Percorrer as páginas tem de devolver cada registo exactamente uma vez.
 */
const owner = () => db.connection('owner')

async function pages(api: any, url: string, total: number, size: number) {
  const seen: string[] = []
  for (let offset = 0; offset < total + size; offset += size) {
    const r = await api.get(`${url}${url.includes('?') ? '&' : '?'}limit=${size}&offset=${offset}`)
    if (r.status() !== 200) throw new Error(`${r.status()} ${JSON.stringify(r.body())}`)
    seen.push(...r.body().data.map((x: any) => x.id as string))
  }
  return seen
}

test.group('paginação | empates na ordenação', (group) => {
  group.each.setup(() => cleanDatabase())

  test('lotes de pagamento criados na mesma transacção: cada um aparece exactamente uma vez', async ({
    client,
    assert,
  }) => {
    const { tenant, admin } = await tenantWithAdmin()
    const api = as(client, await signIn(client, admin.email, tenant.id))
    const le = (
      await api.post('/api/v1/organization/legal-entities', {
        code: 'LEA',
        legalName: 'Entidade A, Lda.',
        taxId: '5000000931',
        countryCode: 'AO',
        functionalCurrency: 'AOA',
      })
    ).body().data
    const acc = (
      await owner().rawQuery(
        `insert into financial_accounts (tenant_id, legal_entity_id, kind, code, name, currency) values (?, ?, 'CASH', 'CX', 'Caixa', 'AOA') returning id`,
        [tenant.id, le.id]
      )
    ).rows[0]
    const N = 40
    const ids = (
      await owner().rawQuery(
        `insert into finance_payment_batches (tenant_id, legal_entity_id, financial_account_id, currency, value_date, method, reference, request_key)
         select ?, ?, ?, 'AOA', '2026-06-01', 'CASH', 'ORD-' || g, 'empate-' || g from generate_series(1, ?) g returning id`,
        [tenant.id, le.id, acc.id, N]
      )
    ).rows.map((r: any) => r.id as string)
    const seen = await pages(api, '/api/v1/finance/batches', N, 5)
    const dup = seen.filter((x, i) => seen.indexOf(x) !== i)
    const missing = ids.filter((x: string) => !seen.includes(x))
    assert.deepEqual(
      { repetidos: dup.length, emFalta: missing.length, vistos: seen.length },
      { repetidos: 0, emFalta: 0, vistos: N }
    )

    // Movimentos de tesouraria pendentes: mesma data-valor e mesmo created_at.
    const txIds = (
      await owner().rawQuery(
        `insert into treasury_transactions (tenant_id, legal_entity_id, financial_account_id, direction, kind, amount, currency,
           value_date, description, request_key)
         select ?, ?, ?, 'IN', 'MANUAL', g, 'AOA', '2026-06-01', 'Empate ' || g, 'empate-mov-' || g from generate_series(1, ?) g
         returning id`,
        [tenant.id, le.id, acc.id, N]
      )
    ).rows.map((r: any) => r.id as string)
    const seenTx = await pages(api, `/api/v1/finance/transactions?accountId=${acc.id}`, N, 5)
    assert.deepEqual(
      {
        repetidos: seenTx.filter((x, i) => seenTx.indexOf(x) !== i).length,
        emFalta: txIds.filter((x: string) => !seenTx.includes(x)).length,
      },
      { repetidos: 0, emFalta: 0 }
    )
  })
})
