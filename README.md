# Loans Service

Part of the Campus Device Loan System (CIS3039-N, Cloud Native DevOps).
Fortune Stephen, d3101872.

An HTTP API on Azure Functions (Node.js 22, TypeScript) that stores data in Cosmos DB.
It also holds the Bicep files for the whole system's Azure resources.

## Endpoints

All routes start with `/api`.

| Method | Route | Who | What it does |
|---|---|---|---|
| GET | `/health` | anyone | Liveness check |
| GET | `/ready` | anyone | Checks the database can be reached (503 if not) |
| GET | `/models` | anyone | Device models: brand, model, category |
| GET | `/models/availability` | student, staff | Available and total count per model |
| POST | `/reservations` `{ "modelId": "..." }` | student | Reserves a device; return date is 2 days later |
| GET | `/reservations/mine` | student | The signed-in student's loans |
| POST | `/subscriptions` `{ "modelId": "..." }` | student | Join the waitlist for a model |
| GET | `/loans?status=reserved` | staff | List loans (reserved, collected or returned) |
| POST | `/loans/{id}/collect` | staff | Mark as collected (saves the time) |
| POST | `/loans/{id}/return` | staff | Mark as returned (saves the time, notifies the waitlist) |

Protected routes need an Auth0 access token in `Authorization: Bearer <token>`.
No token or a bad token gives 401. The wrong role gives 403.

Every response has an `x-correlation-id` header. Send your own and it is reused, so one
action can be traced through the logs of both services.

## How a reservation stays safe when two people click at once

Each physical device is one Cosmos DB document. To reserve, the service reads the available
devices, then saves the first one as `reserved` only if its ETag (version) has not changed
since it was read. If another request got there first, Cosmos DB refuses the write (HTTP 412),
and the service tries the next device. When none are left it returns 409.
`test/loanService.test.ts` fires 10 reservations at 2 devices and checks that exactly 2 succeed.

## Run locally

```bash
npm install
npm test          # unit tests
npm run build
cp local.settings.example.json local.settings.json   # then fill in your values
npm start         # needs Azure Functions Core Tools v4
```

## Folders

- `src/functions/api.ts` HTTP routes
- `src/lib/loanService.ts` reservation, collect, return and waitlist logic
- `src/lib/auth.ts` access token checks and role checks
- `src/store/` Cosmos DB store, plus an in-memory version for tests
- `src/events/` publishes loan events to Service Bus
- `scripts/seed.ts` demo data, loaded by the pipeline after each deployment
- `infra/main.bicep` all Azure resources for one environment
- `.github/workflows/` CI/CD

## Pipeline

`ci-cd.yml` runs on every push: type check, tests, build, Bicep check.
On `main` it then calls `deploy.yml` for **test** and, after approval, **production**.
Each deployment applies the Bicep, seeds demo data, deploys the code and runs a smoke test.

GitHub settings it needs (repository variables): `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
`AZURE_SUBSCRIPTION_ID`, `AUTH0_DOMAIN`, `AUTH0_AUDIENCE`. Optional: `ENABLE_EVENTS`, `ALERT_EMAIL`,
and secrets `SMTP_USER`, `SMTP_PASSWORD`.
