/**
 * Corre tarefas assíncronas uma de cada vez e devolve os resultados pela ordem (como `Promise.all`, mas em série).
 * Para consultas na mesma transacção: a ligação não aceita consultas em paralelo (o `pg` avisa e deixará de as aceitar).
 */
export async function inSeries(tasks: readonly (() => PromiseLike<any>)[]): Promise<any[]> {
  const out: any[] = []
  for (const task of tasks) out.push(await task())
  return out
}
