import db from '@adonisjs/lucid/services/db'

/*
 * Falhas técnicas provocadas nos testes: um gatilho que faz falhar com texto interno (SQL, nomes de tabelas, um "token")
 * qualquer inserção numa tabela, para provar que esse texto nunca chega a quem usa a aplicação.
 */
const owner = () => db.connection('owner')
export const SECRET = 'segredo_interno_tabela_x'
const INTERNAL = `relation "${SECRET}" violates constraint: SELECT * FROM journal_lines WHERE token = 'abc'`
/** Pedaços do texto técnico que não podem aparecer em respostas nem em motivos gravados. */
export const LEAKS = [SECRET, 'insert into', 'SELECT', 'token', 'relation "']

export async function withFailingInsert<T>(table: string, fn: () => Promise<T>): Promise<T> {
  await owner()
    .rawQuery(`create or replace function audit_boom() returns trigger language plpgsql as $$
    begin raise exception '${INTERNAL.replaceAll("'", "''")}'; end $$`)
  await owner().rawQuery(
    `create trigger audit_boom before insert on ${table} for each row execute function audit_boom()`
  )
  try {
    return await fn()
  } finally {
    await owner().rawQuery(`drop trigger if exists audit_boom on ${table}`)
    await owner().rawQuery(`drop function if exists audit_boom()`)
  }
}
