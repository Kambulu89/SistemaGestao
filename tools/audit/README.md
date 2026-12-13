# Ferramentas da auditoria técnica (concorrência, carga, segurança)

Scripts usados na auditoria de 2026-12 (`docs/reports/auditoria-tecnica-2026-12.md`). Correm **só** contra uma base de
auditoria dedicada, `app_audit`, nunca contra a de desenvolvimento (`app`) nem contra produção: `start-instances.sh`
recusa arrancar com outra base e as consultas de verificação ligam-se explicitamente a `app_audit`.

## Preparação (uma vez)

```bash
# Base própria, com as mesmas contas (app_owner / app) da instalação local
psql -d postgres -c 'CREATE DATABASE app_audit OWNER app_owner'
psql -d app_audit -c 'ALTER SCHEMA public OWNER TO app_owner' -c 'REVOKE ALL ON SCHEMA public FROM PUBLIC' \
  -c 'GRANT USAGE ON SCHEMA public TO app'
cd backend
DB_DATABASE=app_audit npm run migrate && DB_DATABASE=app_audit node ace catalog:sync
DB_DATABASE=app_audit DEMO_PASSWORD='…' npm run seed:demo
DB_DATABASE=app_audit node ace platform:admin --email=admin@demo.invalid
node ace build
```

## Executar

```bash
bash tools/audit/start-instances.sh        # 2 instâncias (3401, 3402) + balanceador round-robin (3400)
export AUDIT_PASSWORD='…'                  # a DEMO_PASSWORD acima (nunca no Git)
node tools/audit/concurrency.mjs           # S1–S6: o mesmo pedido em simultâneo nas 2 instâncias; confere a base
node tools/audit/load.mjs 20 30            # carga: concorrência 20 durante 30 s; p50/p95/p99, CPU, memória, ligações
node tools/audit/csrf-cors.mjs             # CORS, CSRF, login por formulário, logout entre instâncias
node tools/audit/ratelimit-probe.mjs       # limitador de entradas (bloqueia contas de demonstração 15 min!)
```

`attachments-multi.mjs` precisa de duas instâncias extra (3405 e 3406) com `ATTACHMENTS_DIR` diferentes, como duas
máquinas: mostra que, com armazenamento em disco local, um anexo carregado numa instância não se descarrega na outra.

Notas:

- As verificações na base usam `su postgres -c psql` (acesso local de administrador ao PostgreSQL da máquina de teste).
- `ratelimit-probe.mjs` e os testes de carga accionam o limitador de entradas; entre corridas limpe
  `rate_limit_counters` **só** na `app_audit`.
- O frontend aponta para o balanceador com `ng serve --port 4300 --proxy-config <proxy com target http://127.0.0.1:3400>`;
  os scripts E2E (`e2e/`) correm então com `E2E_BASE_URL=http://localhost:4300`.
