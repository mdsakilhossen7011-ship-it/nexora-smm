"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const mysql = require("mysql2/promise");
const { createServer } = require("node:http");

const uri = process.env.MYSQL_TEST_URL;

test("applied MySQL initial migration stays aligned with the reviewed schema draft", async () => {
  const root = path.join(__dirname, "..", "database");
  const [draft, migration] = await Promise.all([
    fs.readFile(path.join(root, "schema.mysql.draft.sql"), "utf8"),
    fs.readFile(path.join(root, "migrations/mysql/20261221_initial_schema.sql"), "utf8")
  ]);
  const normalize = sql => sql.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ").trim();
  assert.equal(normalize(migration), normalize(draft));
});

test("MySQL 8 draft schema: applies cleanly to an empty disposable database", {
  skip: !uri ? "Set MYSQL_TEST_URL to a disposable MySQL 8 test database." : false,
  timeout: 60000
}, async () => {
  const sql = await fs.readFile(path.join(__dirname, "../database/schema.mysql.draft.sql"), "utf8");
  // Remove full-line SQL comments before splitting: comment text may contain semicolons.
  const statements = sql
    .replace(/^\s*--.*$/gm, "")
    .split(";")
    .map(statement => statement.trim())
    .filter(Boolean);
  assert.ok(statements.length >= 20, "Expected a substantial schema definition");

  const parsed = new URL(uri);
  const connection = await mysql.createConnection({
    host: parsed.hostname,
    port: Number(parsed.port || 3306),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    allowPublicKeyRetrieval: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false
  });
  try {
    const [versionRows] = await connection.query("SELECT VERSION() AS version");
    assert.match(String(versionRows[0].version), /^8\./, "Integration target must be MySQL 8.x");

    // Bootstrap a genuinely empty database through the same command used on Jinix.
    const initialSchema = await fs.readFile(
      path.join(__dirname, "../database/migrations/mysql/20261221_initial_schema.sql"),
      "utf8"
    );
    assert.equal(initialSchema, sql, "Initial schema migration must match the reviewed schema draft");
    const { run: runMysqlMigrations } = require("../scripts/mysql-migrate");
    const migrationArgs = ["node", "scripts/mysql-migrate.js", "apply"];
    await runMysqlMigrations(migrationArgs, { MYSQL_DATABASE_URL: uri });

    for (let pass = 1; pass <= 2; pass += 1) {
      for (let index = 0; index < statements.length; index += 1) {
        try {
          await connection.query(statements[index]);
        } catch (error) {
          error.message = "MySQL schema pass " + pass + ", statement " + (index + 1) + " failed: " + error.message
            + "\nSQL: " + statements[index].slice(0, 1200);
          throw error;
        }
      }
    }

    const expectedTables = [
      "users", "sessions", "referral_settings", "wallet_accounts",
      "commission_accounts", "wallet_ledger", "services", "orders",
      "money_requests", "support_tickets", "ticket_messages",
      "support_attachments", "announcements", "audit_logs",
      "currency_settings", "crypto_payment_settings", "money_request_settings",
      "user_api_keys", "site_settings", "payment_settings", "notifications",
      "ff_reseller_webhook_events", "real_ads_orders",
      "platform_currency_settings", "currency_conversion_batches"
    ];
    const [rows] = await connection.execute(
      "SELECT TABLE_NAME FROM information_schema.tables WHERE table_schema = DATABASE()"
    );
    const actual = new Set(rows.map(row => row.TABLE_NAME));
    for (const table of expectedTables) {
      assert.ok(actual.has(table), "Missing expected table: " + table);
    }

    const [engineRows] = await connection.execute(
      "SELECT TABLE_NAME,ENGINE FROM information_schema.tables WHERE table_schema=DATABASE() AND TABLE_TYPE='BASE TABLE'"
    );
    const engines = new Map(engineRows.map(row => [row.TABLE_NAME, row.ENGINE]));
    for (const table of expectedTables) {
      assert.equal(engines.get(table), "InnoDB", table + " must use transactional InnoDB storage");
    }
    const [foreignKeyRows] = await connection.execute(
      "SELECT COUNT(*) AS total FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type='FOREIGN KEY'"
    );
    assert.ok(Number(foreignKeyRows[0].total) >= 20, "Expected relational foreign-key constraints to be present");
    const [checkRows] = await connection.execute(
      "SELECT COUNT(*) AS total FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type='CHECK'"
    );
    assert.ok(Number(checkRows[0].total) >= 15, "Expected MySQL CHECK constraints to be enforced");

    const [defaultRows] = await connection.execute(
      "SELECT TABLE_NAME,COLUMN_NAME,COLUMN_DEFAULT,EXTRA FROM information_schema.columns WHERE table_schema=DATABASE() AND ((table_name='site_settings' AND column_name='message') OR (table_name='audit_logs' AND column_name='details') OR (table_name='ff_reseller_webhook_events' AND column_name='payload'))"
    );
    const defaults = new Map(defaultRows.map(row => [row.TABLE_NAME + "." + row.COLUMN_NAME, row]));
    for (const key of ["site_settings.message", "audit_logs.details", "ff_reseller_webhook_events.payload"]) {
      const column = defaults.get(key);
      assert.ok(column && (column.COLUMN_DEFAULT !== null || /DEFAULT_GENERATED/i.test(column.EXTRA || "")), key + " must preserve the PostgreSQL default");
    }

    const [generatedColumns] = await connection.execute(
      "SELECT COLUMN_NAME, EXTRA FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'money_requests' AND column_name = 'deposit_trx_key'"
    );
    assert.equal(generatedColumns.length, 1, "Deposit transaction deduplication column must exist");
    assert.match(generatedColumns[0].EXTRA, /STORED GENERATED/i);

    const [uniqueIndexes] = await connection.execute(
      "SELECT INDEX_NAME FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'money_requests' AND index_name = 'money_requests_deposit_trx_unique' AND non_unique = 0"
    );
    assert.equal(uniqueIndexes.length, 1, "Deposit transaction deduplication unique index must exist");

    const requiredIndexes = [
      ["sessions", "sessions_user_idx"],
      ["sessions", "sessions_expiry_idx"],
      ["users", "users_referred_by_idx"],
      ["wallet_ledger", "wallet_ledger_user_date_idx"],
      ["orders", "orders_user_date_idx"],
      ["orders", "orders_service_id_idx"],
      ["money_requests", "money_requests_user_date_idx"],
      ["support_tickets", "support_tickets_user_updated_idx"],
      ["ticket_messages", "ticket_messages_ticket_date_idx"],
      ["ticket_messages", "ticket_messages_created_at_idx"],
      ["user_api_keys", "user_api_keys_user_active_idx"],
      ["user_api_keys", "user_api_keys_active_lookup_idx"],
      ["ff_reseller_webhook_events", "ff_reseller_webhook_events_order_date_idx"],
      ["real_ads_orders", "real_ads_orders_user_date_idx"],
      ["real_ads_orders", "real_ads_orders_status_date_idx"]
    ];
    const [indexRows] = await connection.execute(
      "SELECT TABLE_NAME,INDEX_NAME FROM information_schema.statistics WHERE table_schema=DATABASE()"
    );
    const indexKeys = new Set(indexRows.map(row => row.TABLE_NAME + "." + row.INDEX_NAME));
    for (const [table, index] of requiredIndexes) {
      assert.ok(indexKeys.has(table + "." + index), "Missing required index " + table + "." + index);
    }
    const [referralUnique] = await connection.execute(
      "SELECT INDEX_NAME FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='users' AND column_name='referral_code' AND non_unique=0"
    );
    assert.ok(referralUnique.length >= 1, "Referral code must remain unique under MySQL collation");

    const [messageIndexes] = await connection.execute(
      "SELECT INDEX_NAME FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'ticket_messages' AND index_name = 'ticket_messages_created_at_idx'"
    );
    assert.equal(messageIndexes.length, 1, "Support message cleanup index must exist");

    const [referralIndexes] = await connection.execute(
      "SELECT INDEX_NAME FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'users' AND index_name = 'users_referred_by_idx'"
    );
    assert.equal(referralIndexes.length, 1, "Referral parent lookup index must exist");

    for (const [table, expectedCount] of [["referral_settings", 1], ["currency_settings", 1], ["money_request_settings", 1], ["crypto_payment_settings", 1], ["platform_currency_settings", 1]]) {
      const [seedRows] = await connection.execute("SELECT COUNT(*) AS total FROM `" + table + "`");
      assert.equal(Number(seedRows[0].total), expectedCount, "Expected exactly one safe singleton seed in " + table);
    }

    // Exercise the separate, idempotent startup data migration on disposable rows.
    await connection.execute(
      "INSERT INTO users (id,full_name,username,email,password_hash,referral_code) VALUES " +
      "('11111111-1111-4111-8111-111111111111','Test Null Referral','test_ref_null','test-ref-null@example.invalid','x',NULL)," +
      "('22222222-2222-4222-8222-222222222222','Test Kept Referral','test_ref_keep','test-ref-keep@example.invalid','x','KEEP-ME')"
    );
    const startupSql = await fs.readFile(
      path.join(__dirname, "../database/migrations/mysql/20261221_startup_data_backfill.sql"),
      "utf8"
    );
    const startupStatements = startupSql
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map(statement => statement.trim())
      .filter(Boolean);
    for (let pass = 1; pass <= 2; pass += 1) {
      for (const statement of startupStatements) {
        await connection.query(statement);
      }
    }
    const [referralRows] = await connection.execute(
      "SELECT id, referral_code FROM users WHERE id IN (?,?) ORDER BY id",
      ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]
    );
    assert.equal(referralRows[0].referral_code, "NX1111111111");
    assert.equal(referralRows[1].referral_code, "KEEP-ME", "Existing referral codes must never be overwritten");
    const [ffRows] = await connection.execute(
      "SELECT COUNT(*) AS total FROM services WHERE category='free_fire' AND LOWER(name) IN ('25 diamonds','50 diamonds','100 diamonds','210 diamonds','530 diamonds','1,060 diamonds')"
    );

    assert.equal(Number(ffRows[0].total), 6, "Free Fire package migration must be idempotent");

    // The empty-database bootstrap above applied both versioned migrations.
    let [migrationRows] = await connection.query("SELECT COUNT(*) AS total FROM schema_migrations");
    assert.equal(Number(migrationRows[0].total), 3, "migration runner should record all three versioned migrations");
    await runMysqlMigrations(migrationArgs, { MYSQL_DATABASE_URL: uri });
    [migrationRows] = await connection.query("SELECT COUNT(*) AS total FROM schema_migrations");
    assert.equal(Number(migrationRows[0].total), 3, "second migration run should be a no-op");

    // Exercise the actual MySQL adapter and registered Express routes against
    // the disposable MySQL 8 schema, not only a fake pool.
    const { createMysqlAdapter } = require("../server/mysql-adapter");
    const { createMysqlApp } = require("../server/mysql-runtime");
    const runtimePool = createMysqlAdapter(mysql, { uri, connectionLimit: 2 });
    let smmCoderAddCalls = 0;
    const runtimeErrors = [];
    const app = createMysqlApp({
      pool: runtimePool,
      env: {
        NODE_ENV: "test",
        SESSION_SECRET: "nexora-real-mysql-test-session-secret-32-chars-minimum",
        APP_ORIGIN: "http://localhost"
      },
      logger: { error: (...args) => runtimeErrors.push(args.map(value => value && (value.stack || value.message) || String(value)).join(" ")), info() {}, warn() {} },
      routeDependencies: {
        secret: "mysql-disposable-ff-webhook-secret",
        googleClientId: "nexora-mysql-test-google-client",
        fetchImpl: async url => {
          assert.match(String(url), /oauth2\.googleapis\.com\/tokeninfo/);
          return {
            ok: true,
            json: async () => ({
              aud: "nexora-mysql-test-google-client",
              iss: "https://accounts.google.com",
              exp: String(Math.floor(Date.now() / 1000) + 3600),
              email_verified: "true",
              sub: "nexora-mysql-google-subject",
              email: "google-runtime-" + Date.now() + "@example.invalid",
              name: "Google Runtime Test"
            })
          };
        },
        smmCoderRequest: async (action, payload) => {
          if (action !== "add") return { status: "Pending", remains: "0" };
          smmCoderAddCalls += 1;
          if (payload.link === "reject-target") {
            throw Object.assign(new Error("Disposable supplier rejection"), { providerRejected: true });
          }
          return { order: "987654" };
        }
      }
    });
    const server = createServer(app);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const base = "http://127.0.0.1:" + server.address().port;
      for (const endpoint of [
        "/api/health",
        "/api/services",
        "/api/public/recent-orders",
        "/api/public/announcements",
        "/api/public/notifications",
        "/api/public/money-limits",
        "/api/public/payment-settings",
        "/api/platform-currency"
      ]) {
        const response = await fetch(base + endpoint);
        assert.equal(response.status, 200, endpoint + " should work against real MySQL");
        const body = await response.json();
        assert.ok(body && typeof body === "object", endpoint + " should return JSON");
      }
      // Exercise registration, session persistence, login, and logout against MySQL.
      const email = "mysql-runtime-" + Date.now() + "@example.invalid";
      const username = "mysqlrt_" + Date.now().toString(36);
      let registeredUserId = null;
      let referredUserId = null;
      let integrationServiceId = null;
      try {
        const googleConfig = await fetch(base + "/api/auth/google-config");
      assert.equal(googleConfig.status, 200);
      assert.equal((await googleConfig.json()).clientId, "nexora-mysql-test-google-client");
      const googleSignIn = await fetch(base + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: "x".repeat(150) })
      });
      assert.equal(googleSignIn.status, 201, "Google identity verification should create a MySQL account");
      const googleBody = await googleSignIn.json();
      assert.match(googleBody.user.email, /^google-runtime-/);
      const googleCookie = (googleSignIn.headers.get("set-cookie") || "").split(";")[0];
      assert.match(googleCookie, /^nexora_session=/);
      const googleProfile = await fetch(base + "/api/me", {
        headers: { Cookie: googleCookie }
      });
      assert.equal(googleProfile.status, 200, "Google sign-in session should read its MySQL account");
      const googleProfileBody = await googleProfile.json();
      await runtimePool.query("DELETE FROM users WHERE email=?", [googleProfileBody.user.email]);
      const registration = await fetch(base + "/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: "MySQL Runtime Test",
            username,
            email,
            password: "Runtime-Test-Password-123"
          })
        });
        assert.equal(registration.status, 201, "registration should create a MySQL user");
        const registered = await registration.json();
        assert.equal(registered.user.email, email);
        registeredUserId = registered.user.id;
        const registrationCookie = (registration.headers.get("set-cookie") || "").split(";")[0];
        assert.match(registrationCookie, /^nexora_session=/);

        const profile = await fetch(base + "/api/me", {
          headers: { Cookie: registrationCookie }
        });
        assert.equal(profile.status, 200, "new MySQL session should read the account");
        const profileBody = await profile.json();
        assert.equal(profileBody.user.email, email);
        assert.equal(String(profileBody.user.balance_minor), "0");

        const referralProfile = await fetch(base + "/api/referrals/me", {
          headers: { Cookie: registrationCookie }
        });
        assert.equal(referralProfile.status, 200);
        const referralProfileBody = await referralProfile.json();
        assert.ok(referralProfileBody.referral_code, "registered MySQL user should receive a referral code");
        assert.equal(Number(referralProfileBody.referred_count), 0);


        // Exercise the real MySQL wallet lock, balance update, and ledger write.
        const walletReference = require("node:crypto").randomUUID();
        const { lockBalanceAccount, applyBalanceDelta, insertWalletLedgerEntry } = require("../server/mysql-wallet");
        const walletClient = await runtimePool.connect();
        try {
          await walletClient.begin();
          const lockedWallet = await lockBalanceAccount(walletClient, "wallet", registered.user.id);
          assert.equal(String(lockedWallet.balance_minor), "0");
          await applyBalanceDelta(walletClient, {
            accountType: "wallet",
            userId: registered.user.id,
            balanceDeltaMinor: "500",
            spentDeltaMinor: "0"
          });
          await insertWalletLedgerEntry(walletClient, {
            userId: registered.user.id,
            amountMinor: "500",
            entryType: "admin_adjustment",
            referenceId: walletReference,
            note: "MySQL integration test"
          });
          await walletClient.commit();
        } catch (error) {
          try { await walletClient.rollback(); } catch {}
          throw error;
        } finally {
          walletClient.release();
        }
        const walletAfter = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(walletAfter.rows[0].balance_minor), "500");
        const ledgerAfter = await runtimePool.query(
          "SELECT amount_minor,entry_type FROM wallet_ledger WHERE user_id=? AND reference_id=?",
          [registered.user.id, walletReference]
        );
        assert.equal(ledgerAfter.rowCount, 1);
        assert.equal(String(ledgerAfter.rows[0].amount_minor), "500");
        assert.equal(ledgerAfter.rows[0].entry_type, "admin_adjustment");

        // Exercise deposit approval and withdrawal reservation/rejection against MySQL.
        const { submitDeposit, submitWithdrawal, reviewMoneyRequest } = require("../server/mysql-money-service");
        const trxId = "MYSQLTEST" + Date.now();
        const deposit = await submitDeposit(runtimePool, {
          userId: registered.user.id,
          method: "bkash",
          amountMinor: "1000",
          trxId,
          accountNumber: "01700000000",
          minimumDepositMinor: "100",
          maximumDepositMinor: "5000000"
        });
        let balance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(balance.rows[0].balance_minor), "500", "pending deposit must not credit wallet");
        await assert.rejects(
          submitDeposit(runtimePool, {
            userId: registered.user.id,
            method: "bkash",
            amountMinor: "1000",
            trxId,
            accountNumber: "01700000000",
            minimumDepositMinor: "100",
            maximumDepositMinor: "5000000"
          }),
          error => error.code === "DUPLICATE_DEPOSIT_TRANSACTION" || error.code === "ER_DUP_ENTRY"
        );
        await reviewMoneyRequest(runtimePool, {
          requestId: deposit.id,
          decision: "approved",
          reviewedBy: registered.user.id,
          note: "Disposable MySQL integration approval"
        });
        balance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(balance.rows[0].balance_minor), "1500", "approved deposit should credit exactly once");

        await runtimePool.query(
          "UPDATE commission_accounts SET balance_minor=1000 WHERE user_id=?",
          [registered.user.id]
        );
        const withdrawal = await submitWithdrawal(runtimePool, {
          userId: registered.user.id,
          method: "bkash",
          amountMinor: "400",
          accountNumber: "01700000000",
          minimumWithdrawalMinor: "100"
        });
        let commission = await runtimePool.query(
          "SELECT balance_minor FROM commission_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(commission.rows[0].balance_minor), "600", "legacy BDT withdrawal should reserve commission balance");
        await reviewMoneyRequest(runtimePool, {
          requestId: withdrawal.id,
          decision: "rejected",
          reviewedBy: registered.user.id,
          note: "Legacy BDT withdrawal rejection"
        });
        commission = await runtimePool.query(
          "SELECT balance_minor FROM commission_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(commission.rows[0].balance_minor), "1000", "legacy BDT rejection should restore the reserved commission balance");
        await assert.rejects(
          reviewMoneyRequest(runtimePool, {
            requestId: withdrawal.id,
            decision: "rejected",
            reviewedBy: registered.user.id,
            note: "Duplicate review must not apply twice"
          }),
          error => error.code === "MONEY_REQUEST_ALREADY_REVIEWED"
        );

                // Exercise the full MySQL order transaction and supplier accept/reject paths.
        integrationServiceId = require("node:crypto").randomUUID();
        await runtimePool.query(
          "INSERT INTO services(id,category,name,description,price_per_1000_minor,cost_per_1000_minor,supplier_rate_usd_per_1000,min_quantity,max_quantity,provider_service_id,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,TRUE)",
          [integrationServiceId, "facebook", "MySQL integration service", "Disposable test service", "10000", "0", "0", 1, 1000, "smmcoder:mysql-integration"]
        );
        const previousProviderKey = process.env.SMM_PROVIDER_API_KEY;
        process.env.SMM_PROVIDER_API_KEY = "mysql-disposable-test-key";
        try {
          const orderRequestId = require("node:crypto").randomUUID();
          const orderResponse = await fetch(base + "/api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: registrationCookie },
            body: JSON.stringify({ serviceId: integrationServiceId, requestId: orderRequestId, target: "https://example.invalid/post", quantity: 10 })
          });
          assert.equal(orderResponse.status, 201, "MySQL order should be accepted by the supplier stub");
          const acceptedOrder = await orderResponse.json();
          assert.equal(acceptedOrder.order.status, "processing");
          assert.equal(acceptedOrder.providerOrderId, "987654");
          assert.equal(smmCoderAddCalls, 1);

          const duplicateOrder = await fetch(base + "/api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: registrationCookie },
            body: JSON.stringify({ serviceId: integrationServiceId, requestId: orderRequestId, target: "https://example.invalid/post", quantity: 10 })
          });
          assert.equal(duplicateOrder.status, 200, "replayed order request must return the original order");
          assert.equal((await duplicateOrder.json()).duplicate, true);
          assert.equal(smmCoderAddCalls, 1, "idempotent replay must not call supplier twice");

          const rejectedOrderId = require("node:crypto").randomUUID();
          const rejectedResponse = await fetch(base + "/api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json", Cookie: registrationCookie },
            body: JSON.stringify({ serviceId: integrationServiceId, requestId: rejectedOrderId, target: "reject-target", quantity: 10 })
          });
          assert.equal(rejectedResponse.status, 502, "supplier rejection should be surfaced");
          const rejectedBody = await rejectedResponse.json();
          assert.equal(rejectedBody.refunded, true);
          assert.equal(rejectedBody.order.status, "refunded");
          assert.equal(smmCoderAddCalls, 2);

          const orderBalance = await runtimePool.query(
            "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
            [registered.user.id]
          );
          assert.equal(String(orderBalance.rows[0].balance_minor), "1400", "accepted order charge remains deducted; rejected order is refunded");
          const orderRows = await runtimePool.query(
            "SELECT status,provider_order_id FROM orders WHERE user_id=? AND service_id=? ORDER BY created_at",
            [registered.user.id, integrationServiceId]
          );
          assert.equal(orderRows.rowCount, 2);
          assert.equal(orderRows.rows[0].status, "processing");
          assert.equal(orderRows.rows[0].provider_order_id, "987654");
          assert.equal(orderRows.rows[1].status, "refunded");
        } finally {
          if (previousProviderKey === undefined) delete process.env.SMM_PROVIDER_API_KEY;
          else process.env.SMM_PROVIDER_API_KEY = previousProviderKey;
        }

        // Exercise customer developer API key creation, use, and revocation on MySQL.
        const apiKeyResponse = await fetch(base + "/api/developer/api-key", {
          method: "POST",
          headers: { Cookie: registrationCookie }
        });
        assert.equal(apiKeyResponse.status, 200);
        const apiKeyBody = await apiKeyResponse.json();
        assert.match(apiKeyBody.key, /^nx_live_[A-Za-z0-9_-]{30,}$/);
        const apiBalance = await fetch(base + "/api/v2", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: apiKeyBody.key, action: "balance" })
        });
        assert.equal(apiBalance.status, 200);
        const apiBalanceBody = await apiBalance.json();
        assert.equal(apiBalanceBody.balance, 14);
        assert.equal(apiBalanceBody.currency, "BDT");
        const apiServices = await fetch(base + "/api/v2", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: apiKeyBody.key, action: "services" })
        });
        assert.equal(apiServices.status, 200);
        const apiServicesBody = await apiServices.json();
        assert.ok(apiServicesBody.some(service => service.service === integrationServiceId));
        const revokeApiKey = await fetch(base + "/api/developer/api-key", {
          method: "DELETE",
          headers: { Cookie: registrationCookie }
        });
        assert.equal(revokeApiKey.status, 200);
        const revokedApiCall = await fetch(base + "/api/v2", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: apiKeyBody.key, action: "balance" })
        });
        assert.equal(revokedApiCall.status, 401, "revoked developer key must stop authenticating");

        // Exercise the FF Reseller HMAC webhook and idempotent refund on real MySQL.
        const ffServiceId = require("node:crypto").randomUUID();
        const ffOrderId = require("node:crypto").randomUUID();
        await runtimePool.query(
          "INSERT INTO services(id,category,name,description,price_per_1000_minor,cost_per_1000_minor,supplier_rate_usd_per_1000,min_quantity,max_quantity,provider_service_id,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,TRUE)",
          [ffServiceId, "free_fire", "MySQL FF webhook test", "Disposable FF service", "200", "0", "0", 1, 10, "ffreseller:mysql-test"]
        );
        await runtimePool.query(
          "INSERT INTO orders(id,user_id,service_id,target,quantity,charge_minor,status,provider_order_id) VALUES(?,?,?,?,?,'200','processing',?)",
          [ffOrderId, registered.user.id, ffServiceId, "123456789", 1, ffOrderId]
        );
        await runtimePool.query(
          "UPDATE wallet_accounts SET balance_minor=balance_minor-200,total_spent_minor=total_spent_minor+200 WHERE user_id=?",
          [registered.user.id]
        );
        await runtimePool.query(
          "INSERT INTO wallet_ledger(id,user_id,amount_minor,entry_type,reference_id,note) VALUES(?,?,?,'order_charge',?,'FF webhook integration charge')",
          [require("node:crypto").randomUUID(), registered.user.id, "-200", ffOrderId]
        );
        const { createWebhookToken } = require("../server/mysql-ff-webhook-route");
        const webhookToken = createWebhookToken(ffOrderId, "mysql-disposable-ff-webhook-secret");
        const webhookUrl = base + "/api/webhooks/ff-reseller?token=" + encodeURIComponent(webhookToken);
        const failedWebhook = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderid: ffOrderId, status: "failed", content: "Disposable supplier failure" })
        });
        assert.equal(failedWebhook.status, 200, runtimeErrors.join("\n"));
        assert.equal((await failedWebhook.json()).status, "refunded");
        const webhookOrder = await runtimePool.query("SELECT status FROM orders WHERE id=?", [ffOrderId]);
        assert.equal(webhookOrder.rows[0].status, "refunded");
        let webhookBalance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(webhookBalance.rows[0].balance_minor), "1400", "failed FF webhook must restore the order charge");
        const replayedWebhook = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderid: ffOrderId, status: "failed" })
        });
        assert.equal(replayedWebhook.status, 200);
        assert.equal((await replayedWebhook.json()).alreadyFinal, true);
        webhookBalance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(webhookBalance.rows[0].balance_minor), "1400", "replayed FF webhook must not double-refund");
        const webhookEvents = await runtimePool.query(
          "SELECT COUNT(*) AS total FROM ff_reseller_webhook_events WHERE order_id=?",
          [ffOrderId]
        );
        assert.equal(Number(webhookEvents.rows[0].total), 1);

        // Verify support attachment bytes survive a real MySQL LONGBLOB round-trip.
        const ticketId = require("node:crypto").randomUUID();
        const messageId = require("node:crypto").randomUUID();
        const attachmentId = require("node:crypto").randomUUID();
        const attachmentBytes = Buffer.from([0, 255, 16, 128, 65, 10, 13, 0]);
        await runtimePool.query(
          "INSERT INTO support_tickets(id,user_id,subject) VALUES(?,?,?)",
          [ticketId, registered.user.id, "MySQL binary round-trip test"]
        );
        await runtimePool.query(
          "INSERT INTO ticket_messages(id,ticket_id,sender_id,message) VALUES(?,?,?,?)",
          [messageId, ticketId, registered.user.id, "Binary attachment test"]
        );
        await runtimePool.query(
          "INSERT INTO support_attachments(id,message_id,public_id,secure_url,format,bytes,data,mime_type) VALUES(?,?,?,?,?,?,?,?)",
          [attachmentId, messageId, "mysql-runtime-" + attachmentId, "https://example.invalid/test.png", "png", attachmentBytes.length, attachmentBytes, "image/png"]
        );
        const attachment = await runtimePool.query(
          "SELECT data,mime_type,bytes FROM support_attachments WHERE id=?",
          [attachmentId]
        );
        assert.equal(attachment.rowCount, 1);
        assert.deepEqual(attachment.rows[0].data, attachmentBytes);
        assert.equal(attachment.rows[0].mime_type, "image/png");
        assert.equal(Number(attachment.rows[0].bytes), attachmentBytes.length);

        // Promote only this disposable test account and exercise admin reads.
        await runtimePool.query("UPDATE users SET role='admin' WHERE id=?", [registered.user.id]);

        const referralSettingsUpdate = await fetch(base + "/api/admin/growth/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: registrationCookie },
          body: JSON.stringify({ commissionPercent: 7, enabled: true })
        });
        assert.equal(referralSettingsUpdate.status, 200);
        const referralSettings = await runtimePool.query(
          "SELECT commission_percent,enabled FROM referral_settings WHERE id=TRUE"
        );
        // Verify referral-code signup and referrer statistics against MySQL.
        const referrer = await runtimePool.query(
          "SELECT referral_code FROM users WHERE id=?",
          [registered.user.id]
        );
        const referredEmail = "mysql-referred-" + Date.now() + "@example.invalid";
        const referralRegistration = await fetch(base + "/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: "MySQL Referred User",
            username: "refchild_" + Date.now().toString(36),
            email: referredEmail,
            password: "Runtime-Test-Password-123",
            referralCode: String(referrer.rows[0].referral_code).toLowerCase()
          })
        });
        assert.equal(referralRegistration.status, 201, "valid referral code should allow MySQL registration");
        const referredBody = await referralRegistration.json();
        referredUserId = referredBody.user.id;
        const referralStatsResponse = await fetch(base + "/api/referrals/me", {
          headers: { Cookie: registrationCookie }
        });
        assert.equal(referralStatsResponse.status, 200);
        const referralStats = await referralStatsResponse.json();
        assert.equal(String(referralStats.referred_count), "1", "referrer should see the new referred account");
        assert.equal(Number(referralSettings.rows[0].commission_percent), 7);
        assert.equal(Boolean(referralSettings.rows[0].enabled), true);

        // Exercise the administrator's pending-order cancellation/refund path.
        const adminCancelOrderId = require("node:crypto").randomUUID();
        await runtimePool.query(
          "INSERT INTO orders(id,user_id,service_id,target,quantity,charge_minor,status) VALUES(?,?,?,?,?,'300','pending')",
          [adminCancelOrderId, registered.user.id, integrationServiceId, "https://example.invalid/admin-cancel", 10]
        );
        await runtimePool.query(
          "UPDATE wallet_accounts SET balance_minor=balance_minor-300,total_spent_minor=total_spent_minor+300 WHERE user_id=?",
          [registered.user.id]
        );
        await runtimePool.query(
          "INSERT INTO wallet_ledger(id,user_id,amount_minor,entry_type,reference_id,note) VALUES(?,?,?,'order_charge',?,'Admin cancellation integration charge')",
          [require("node:crypto").randomUUID(), registered.user.id, "-300", adminCancelOrderId]
        );
        const adminCancel = await fetch(base + "/api/admin/orders/" + adminCancelOrderId + "/cancel-refund", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: registrationCookie },
          body: JSON.stringify({ reason: "Disposable MySQL admin cancellation test" })
        });
        assert.equal(adminCancel.status, 200);
        assert.equal((await adminCancel.json()).status, "refunded");
        let adminCancelBalance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(adminCancelBalance.rows[0].balance_minor), "1400", "admin cancellation must restore the order charge");
        const duplicateAdminCancel = await fetch(base + "/api/admin/orders/" + adminCancelOrderId + "/cancel-refund", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: registrationCookie },
          body: JSON.stringify({ reason: "Attempt duplicate refund" })
        });
        assert.equal(duplicateAdminCancel.status, 409, "admin must not refund an already-final order twice");
        adminCancelBalance = await runtimePool.query(
          "SELECT balance_minor FROM wallet_accounts WHERE user_id=?",
          [registered.user.id]
        );
        assert.equal(String(adminCancelBalance.rows[0].balance_minor), "1400");

        for (const endpoint of [
          "/api/admin/users",
          "/api/admin/services",
          "/api/admin/orders",
          "/api/admin/money-requests",
          "/api/admin/activity",
          "/api/admin/real-ads/orders",
          "/api/admin/growth",
          "/api/admin/maintenance",
          "/api/admin/currency",
          "/api/admin/platform-currency",
          "/api/admin/platform-currency/preview",
          "/api/admin/system",
          "/api/admin/payment-settings",
          "/api/admin/crypto-payment-settings",
          "/api/admin/money-limits",
          "/api/admin/announcements",
          "/api/admin/notifications",
          "/api/admin/support/tickets"
        ]) {
          const response = await fetch(base + endpoint, {
            headers: { Cookie: registrationCookie }
          });
          assert.equal(response.status, 200, "admin endpoint should work against real MySQL: " + endpoint);
          await response.json();
        }
        const adminHeaders = { "Content-Type": "application/json", Cookie: registrationCookie };
        const limitsUpdate = await fetch(base + "/api/admin/money-limits", {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify({ minimumDeposit: 150, minimumWithdrawal: 200 })
        });
        assert.equal(limitsUpdate.status, 200, "admin should update money limits on MySQL");
        const limitsCheck = await runtimePool.query(
          "SELECT minimum_deposit_bdt,minimum_withdrawal_bdt FROM money_request_settings WHERE id=TRUE"
        );
        assert.equal(Number(limitsCheck.rows[0].minimum_deposit_bdt), 150);
        assert.equal(Number(limitsCheck.rows[0].minimum_withdrawal_bdt), 200);

        const paymentUpdate = await fetch(base + "/api/admin/payment-settings", {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify({ settings: {
            bkash: { number: "01700000000", type: "personal" },
            nagad: { number: "01800000000", type: "merchant" }
          } })
        });
        assert.equal(paymentUpdate.status, 200, "admin should update payment settings on MySQL");
        const paymentCheck = await runtimePool.query(
          "SELECT COUNT(*) AS total FROM payment_settings WHERE active=TRUE AND method IN ('bkash','nagad')"
        );
        assert.equal(Number(paymentCheck.rows[0].total), 2);

        const cryptoUpdate = await fetch(base + "/api/admin/crypto-payment-settings", {
          method: "PUT",
          headers: adminHeaders,
          body: JSON.stringify({ bep20_address: "0x1234567890abcdef", binance_pay_id: "123456789", usdt_bdt_rate: 128 })
        });
        assert.equal(cryptoUpdate.status, 200, "admin should update crypto payment settings on MySQL");
        const cryptoCheck = await runtimePool.query(
          "SELECT bep20_address,binance_pay_id,usdt_bdt_rate FROM crypto_payment_settings WHERE id=TRUE"
        );
        assert.equal(cryptoCheck.rows[0].bep20_address, "0x1234567890abcdef");
        assert.equal(cryptoCheck.rows[0].binance_pay_id, "123456789");
        assert.equal(Number(cryptoCheck.rows[0].usdt_bdt_rate), 128);

        const adminPage = await fetch(base + "/admin.html", {
          headers: { Cookie: registrationCookie }
        });
        assert.equal(adminPage.status, 200, "active MySQL admin session should open admin.html");
        const supportAdminPage = await fetch(base + "/support-admin.html", {
          headers: { Cookie: registrationCookie }
        });
        assert.equal(supportAdminPage.status, 200, "active MySQL admin session should open support-admin.html");

        const login = await fetch(base + "/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ login: email, password: "Runtime-Test-Password-123" })
        });
        assert.equal(login.status, 200, "password login should authenticate the MySQL user");
        const loginCookie = (login.headers.get("set-cookie") || "").split(";")[0];
        assert.match(loginCookie, /^nexora_session=/);

        const logout = await fetch(base + "/api/auth/logout", {
          method: "POST",
          headers: { Cookie: loginCookie }
        });
        assert.equal(logout.status, 200, "logout should delete the MySQL session");
        const expired = await fetch(base + "/api/me", {
          headers: { Cookie: loginCookie }
        });
        assert.equal(expired.status, 401, "logged-out MySQL session must no longer authenticate");
      } finally {
        if (referredUserId) {
          await runtimePool.query("DELETE FROM users WHERE id=?", [referredUserId]);
        }
        if (registeredUserId) {
          await runtimePool.query("DELETE FROM orders WHERE user_id=?", [registeredUserId]);
          if (integrationServiceId) await runtimePool.query("DELETE FROM services WHERE id=?", [integrationServiceId]);
          await runtimePool.query("DELETE FROM services WHERE name='MySQL FF webhook test' AND category='free_fire'");
          await runtimePool.query("DELETE FROM support_tickets WHERE user_id=?", [registeredUserId]);
          await runtimePool.query("DELETE FROM money_requests WHERE user_id=? OR reviewed_by=?", [registeredUserId, registeredUserId]);
          await runtimePool.query("DELETE FROM wallet_ledger WHERE user_id=? OR created_by=?", [registeredUserId, registeredUserId]);
          await runtimePool.query("DELETE FROM audit_logs WHERE actor_id=?", [registeredUserId]);
        }
        if (referredUserId) await runtimePool.query("DELETE FROM users WHERE id=?", [referredUserId]);
        await runtimePool.query("DELETE FROM users WHERE email=?", [email]);
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
      await runtimePool.end();
    }
  } finally {
    await connection.end();
  }
});
