# USD dual-write audit

Status: NOT READY for `dual_write`, conversion, merge, or production deployment.

The current application stores live wallet and commission balances in BDT minor units. The USD columns are shadow fields only. A rate captured on a request/order is historical metadata; it must not be replaced by a later exchange rate when that transaction is settled.

## Wallet mutation paths that must be covered atomically

| Flow | Current BDT mutation | USD requirement |
|---|---|---|
| New order charge | `createOrder` debits wallet and increases total spent | Debit the exact order USD amount and increase USD total spent in the same DB transaction |
| FF Reseller automatic refund | supplier rejection refund helper | Credit the exact refundable USD amount; preserve original order rate |
| SMMCoder automatic refund | supplier rejection refund helper | Credit exact full/partial USD refund; preserve original order rate |
| Provider cancellation/partial delivery | provider cancellation handler | Credit prorated USD refund using original order charge/rate and deterministic rounding |
| Admin social-order refund | `/api/admin/orders/:id/social-status` | Credit order's USD charge in the same transaction |
| Admin pending-order refund | `/api/admin/orders/:id/cancel-refund` | Credit order's USD charge in the same transaction |
| Deposit approval | `/api/admin/money-requests/:id/review` | Credit `credited_usd_minor` captured when request was created |
| Withdrawal request | `/api/money-requests/withdraw` | Debit commission USD balance using the request's captured rate |
| Withdrawal rejection | `/api/admin/money-requests/:id/review` | Restore the exact `debited_usd_minor` amount |
| Admin wallet adjustment | `/api/admin/users/:id/balance` | Convert the adjustment using the rate locked/captured in that transaction; record both currencies |
| New account creation | registration/login account initialization | Initialize USD shadow balances consistently after conversion state is active |

## Required implementation rules

1. Every BDT and USD balance mutation must occur in one PostgreSQL transaction and lock the affected account row.
2. The USD delta must be supplied by the business operation, not inferred later from the current rate. In particular, deposits and withdrawals must use the rate stored on their money request.
3. Order refunds must use the original order USD charge and the actual refunded BDT fraction. Partial refunds need a deterministic remainder rule so cumulative refunds cannot exceed the original USD charge.
4. Ledger entries must store both amounts, currency, captured rate, and a stable reference/idempotency key. Never rewrite old BDT ledger history.
5. Admin balance changes, supplier callbacks, retries, duplicate webhooks, and every refund helper must be covered.
6. Public customer endpoints, admin finance screens, service catalogue, and public API must not claim USD until the complete dual-write and cutover are verified.
7. Tests must cover rollback on either-side failure, duplicate callbacks, concurrent order/refund operations, rate changes between request and approval, partial refunds, negative-balance prevention, and large integer amounts.

## Current safety guard

The admin readiness preview includes `atomic_dual_write_implemented: false`. This intentionally keeps `cutover_ready` false even when data-count blockers are zero. Do not remove this guard until every path above has atomic dual-write code and integration tests.

## Release sequence

1. Complete and test every mutation path.
2. Back up production database and verify restore.
3. Apply additive migrations only.
4. Backfill shadow balances in a reviewed, idempotent transaction.
5. Verify BDT-to-USD totals, service supplier-currency classification, ledger reconciliation, and zero unsettled requests/orders.
6. Enable dual-write and observe reconciliation.
7. Only then schedule a separately approved USD customer-facing cutover.
