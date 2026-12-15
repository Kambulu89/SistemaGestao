import { test } from '@japa/runner'
import { ApiError } from '#shared/http/api_error'
import { failureReason } from '#shared/failure_reason'

test.group('erros técnicos | motivo de falha que se pode mostrar', () => {
  test('recusa de negócio: a mensagem específica (o primeiro detalhe, se houver) e o código', ({
    assert,
  }) => {
    assert.deepEqual(failureReason(ApiError.conflict('OVER_PAYMENT', 'Excede o em aberto.'), 'x'), {
      code: 'OVER_PAYMENT',
      message: 'Excede o em aberto.',
    })
    assert.deepEqual(
      failureReason(
        ApiError.validation([{ path: 'a', code: 'REQUIRED', message: 'Falta a conta.' }]),
        'x'
      ),
      { code: 'VALIDATION_ERROR', message: 'Falta a conta.' }
    )
  })

  test('erro inesperado: nunca o texto técnico; código genérico e referência do pedido', ({
    assert,
  }) => {
    const db = Object.assign(new Error('duplicate key value violates unique constraint "x_pkey"'), {
      code: '23505',
      detail: 'Key (id)=(1) already exists.',
    })
    for (const e of [
      db,
      new TypeError("Cannot read properties of undefined (reading 'id')"),
      'texto',
      null,
    ]) {
      const r = failureReason(e, 'teste', { requestId: 'pedido-1' })
      assert.equal(r.code, 'INTERNAL_ERROR')
      assert.notInclude(r.message, 'constraint')
      assert.notInclude(r.message, 'undefined')
      assert.notInclude(r.message, 'texto')
      assert.include(r.message, '(referência pedido-1)')
    }
    assert.notInclude(failureReason(new Error('x'), 'teste').message, 'referência')
  })
})
