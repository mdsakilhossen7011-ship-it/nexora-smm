# USD dual-write audit

Status: NOT READY for `dual_write`, conversion, merge, or production deployment. Core application paths have been wired in the feature branch, but integration/concurrency testing, live-data preflight, backup/restore verification, and UI/API end-to-end validation remain.

The current application stores live wallet and commission balances in BDT minor units. The USD columns are shadow fields only. A rate captured on a request/order is historical metadata; it must not be replaced by a later exchange rate when that transaction is settled.

## Wallet mutation paths that must be covered atomically

| Flow | Current BDT mutation | USD requirement |
|---|---|---|
| New order charge | `createOrder` debits wallet and increases total spent | Implemented in feature branch: exact USD debit and USD total spent update in the order transaction; CI syntax/unit checks pass |
| FF Reseller automatic refund | supplier rejection refund helper | Implemented through shared refund helper; preserves order USD snapshot/rate |
| SMMCoder automatic refund | supplier rejection refund helper | Full and partial refunds use shared helper and integer proportional USD amount |
| Provider cancellation/partial delivery | provider cancellation handler | Implemented using original USD order amount and integer proportional refund helper |
| Admin social-order refund | `/api/admin/orders/:id/social-status` | Implemented through shared refund helper in the same transaction |
| Admin pending-order refund | `/api/admin/orders/:id/cancel-refund` | Implemented through shared refund helper in the same transaction |
| Deposit approval | `/api/admin/money-requests/:id/review` | Implemented: credits captured USD snapshot in the approval transaction |
| Withdrawal request | `/api/money-requests/withdraw` | Implemented: captures and debits USD snapshot in the request transaction |
| Withdrawal rejection | `/api/admin/money-requests/:id/review` | Implemented: restores captured USD snapshot in the rejection transaction |
| Admin wallet adjustment | `/api/admin/users/:id/balance` | Implemented: records BDT and rate-derived USD delta atomically |
| New account creation | registration/Google login account initialization | Implemented: creates USD shadow balances at zero when `dual_write` is active; before conversion the conversion batch backfills the accounts |

## Required implementation rules

1. Every BDT and USD balance mutation must occur in one PostgreSQL transaction and lock the affected account row.
2. The USD delta must be supplied by the business operation, not inferred later from the current rate. In particular, deposits and withdrawals must use the rate stored on their money request.
3. Order refunds must use the original order USD charge and the actual refunded BDT fraction. Partial refunds need a deterministic remainder rule so cumulative refunds cannot exceed the original USD charge.
4. Ledger entries must store both amounts, currency, captured rate, and a stable reference/idempotency key. Never rewrite old BDT ledger history.
5. Admin balance changes, supplier callbacks, retries, duplicate webhooks, and every refund helper must be covered.
6. Public customer endpoints, admin finance screens, service catalogue, and public API must not claim USD until the complete dual-write and cutover are verified.
7. Tests must cover rollback on either-side failure, duplicate callbacks, concurrent order/refund operations, rate changes between request and approval, partial refunds, negative-balance prevention, and large integer amounts.
