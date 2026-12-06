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

## Referral commission

- Referral code is attached at registration; Google sign-in creates an account without a referral code.
- When a referred user's order is marked completed by the SMMCoder status sync, FF Reseller fulfilment flow, or admin social-order confirmation, the same database transaction calculates and credits the referrer commission.
- `referral_commission_ledger.order_id` is unique, so retries cannot credit the same order twice.
- The configured `referral_settings.commission_percent` and `enabled` values control the award. Commission is calculated from the order charge; USD shadow amount uses the order's captured USD charge.
- The one-time historical conversion also fills USD snapshots and the captured platform rate for completed deposit/withdrawal request history.
- Commission award integration tests against PostgreSQL are still required; the existing automated suite currently tests the integer calculation helper only.

## Remaining release blockers

- The customer/admin interfaces and public services API still need a full end-to-end review in USD mode.
- The rollout must prevent financial writes between the one-time conversion and enabling the new dual-write application. Use maintenance mode, stop order/deposit/withdrawal traffic, apply and reconcile the conversion, deploy the tested dual-write code, enable `dual_write`, then restore traffic. Do not leave a live BDT-only app writing after conversion.
- Verify every enabled production service's supplier currency and margins against live rows.
- Run PostgreSQL integration/concurrency tests for transaction rollback, duplicate completion/refund events, and concurrent account/order operations.

## Current safety guard

The admin readiness preview includes `atomic_dual_write_implemented: false`. This intentionally keeps `cutover_ready` false even when data-count blockers are zero. Do not remove this guard until every path above has atomic dual-write code and integration tests.

## Release sequence

1. Complete application/UI/API review and PostgreSQL integration/concurrency tests.
2. Back up production database and verify restore.
3. Enable maintenance mode and stop all financial writes.
4. Apply additive migrations, classify live supplier currencies, and resolve pending requests/unsettled orders.
5. Backfill shadow balances in a reviewed, idempotent transaction while the old application is still BDT-only.
6. Verify BDT-to-USD totals, supplier margins, ledger reconciliation, and zero unsettled requests/orders.
7. Deploy the dual-write application, enable `dual_write`, verify balances and transaction reconciliation, then restore traffic.
8. Only then schedule a separately approved USD customer-facing cutover.
