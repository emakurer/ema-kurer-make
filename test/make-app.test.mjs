import test from "node:test";
import assert from "node:assert/strict";
import { validateMakeApp } from "../src/validator.mjs";
import { runConnectionCheck, runModule, runWebhook } from "../src/iml-runtime.mjs";

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    arrayBuffer: async () => Buffer.from(JSON.stringify(data)),
  };
}

function binaryResponse(buf, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
    arrayBuffer: async () => buf,
  };
}

test("Make Custom App schema validator passes all JSON/IMLJSON files with zero errors", () => {
  const result = validateMakeApp();
  assert.equal(result.valid, true, "Validation errors: " + result.errors.join("; "));
  assert.ok(result.filesChecked.length >= 25, "Expected >=25 JSON/IMLJSON files checked");
});

test("connection.imljson verifies GET /health with X-EMA-API-Key and detects test/live mode", async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ ok: true, version: "v1", feature: "CUSTOMER_API_V1", test: true });
  };

  const res = await runConnectionCheck({
    parameters: { apiKey: "ema_test_abc123" },
    fetchImpl: fetchMock,
  });

  assert.equal(res.valid, true);
  assert.equal(res.metadata, "Test mode (ema_test_)");
  assert.equal(calls[0].url, "https://api.emakurer.dk/api/v1/health");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers["X-EMA-API-Key"], "ema_test_abc123");
});

test("createShipment module sends POST /parcels with mapped payload and defaults", async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({
      duplicate: false,
      parcel: {
        id: "pcl_77",
        trackingNumber: "EMA-2026-000777",
        status: "CREATED",
        trackingUrl: "https://emakurer.dk/track/EMA-2026-000777",
        test: true,
      },
      warning: null,
    });
  };

  const out = await runModule({
    moduleName: "createShipment",
    connection: { apiKey: "ema_test_abc123" },
    parameters: {
      orderReference: "ORD-777",
      recipientName: "Sofie Holm",
      deliveryAddress: "Roskildevej 12",
      deliveryPostal: "2630",
      deliveryCity: "Taastrup",
      weightKg: 3.2,
    },
    fetchImpl: fetchMock,
  });

  assert.equal(calls[0].url, "https://api.emakurer.dk/api/v1/parcels");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["X-EMA-API-Key"], "ema_test_abc123");
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.orderReference, "ORD-777");
  assert.equal(sent.serviceType, "SAME_DAY_EVENING");
  assert.equal(sent.source, "api_v1");
  assert.equal(sent.weightKg, 3.2);
  assert.equal(out.parcel.trackingNumber, "EMA-2026-000777");
});

test("trackShipment and cancelShipment map URL-encoded trackingNumber to exact routes", async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/cancel")) {
      return jsonResponse({ cancelled: true, alreadyCancelled: false, parcel: { id: "pcl_77", trackingNumber: "EMA 777", status: "CANCELLED" } });
    }
    return jsonResponse({ trackingNumber: "EMA 777", status: "OUT_FOR_DELIVERY", timeline: [] });
  };

  const tracked = await runModule({
    moduleName: "trackShipment",
    connection: { apiKey: "ema_test_abc123" },
    parameters: { trackingNumber: "EMA 777" },
    fetchImpl: fetchMock,
  });
  assert.equal(calls[0].url, "https://api.emakurer.dk/api/v1/parcels/EMA%20777");
  assert.equal(tracked.status, "OUT_FOR_DELIVERY");

  const cancelled = await runModule({
    moduleName: "cancelShipment",
    connection: { apiKey: "ema_test_abc123" },
    parameters: { trackingNumber: "EMA 777" },
    fetchImpl: fetchMock,
  });
  assert.equal(calls[1].url, "https://api.emakurer.dk/api/v1/parcels/EMA%20777/cancel");
  assert.equal(calls[1].init.method, "POST");
  assert.equal(cancelled.cancelled, true);
});

test("getLabel downloads PDF and ZPL as binary buffers with correct contentType and fileName", async () => {
  const calls = [];
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith(".zpl")) return binaryResponse(Buffer.from("^XA^FDEMA^FS^XZ"));
    return binaryResponse(Buffer.from("%PDF-1.4 label"));
  };

  const pdf = await runModule({
    moduleName: "getLabel",
    connection: { apiKey: "ema_test_abc123" },
    parameters: { trackingNumber: "EMA-2026-000777" },
    fetchImpl: fetchMock,
  });
  assert.equal(calls[0].url, "https://api.emakurer.dk/api/v1/parcels/EMA-2026-000777/label.pdf");
  assert.equal(pdf.contentType, "application/pdf");
  assert.equal(pdf.fileName, "ema-label-EMA-2026-000777.pdf");
  assert.ok(Buffer.isBuffer(pdf.data));

  const zpl = await runModule({
    moduleName: "getLabel",
    connection: { apiKey: "ema_test_abc123" },
    parameters: { trackingNumber: "EMA-2026-000777", format: "zpl" },
    fetchImpl: fetchMock,
  });
  assert.equal(calls[1].url, "https://api.emakurer.dk/api/v1/parcels/EMA-2026-000777/label.zpl");
  assert.equal(zpl.contentType, "text/plain");
  assert.equal(zpl.fileName, "ema-label-EMA-2026-000777.zpl");
});

test("base.imljson maps HTTP 401/400/429 errors to Make error types", async () => {
  await assert.rejects(
    () =>
      runModule({
        moduleName: "trackShipment",
        connection: { apiKey: "bad_key" },
        parameters: { trackingNumber: "EMA-1" },
        fetchImpl: async () => jsonResponse({ error: "Invalid API key", code: "UNAUTHORIZED" }, 401),
      }),
    (err) => {
      assert.equal(err.makeErrorType, "InvalidAccessTokenError");
      assert.match(err.message, /Invalid API key/);
      return true;
    },
  );

  await assert.rejects(
    () =>
      runModule({
        moduleName: "createShipment",
        connection: { apiKey: "ema_test_abc123" },
        parameters: { orderReference: "ORD-1", recipientName: "X", deliveryAddress: "Y", deliveryPostal: "8000" },
        fetchImpl: async () => jsonResponse({ error: "Outside Sjælland coverage", code: "POSTAL_NOT_COVERED", field: "deliveryPostal" }, 400),
      }),
    (err) => {
      assert.equal(err.makeErrorType, "DataError");
      assert.match(err.message, /POSTAL_NOT_COVERED/);
      assert.match(err.message, /deliveryPostal/);
      return true;
    },
  );
});

test("watchParcelStatus webhook verifies optional secret and filters by status", () => {
  const payload = {
    event: "parcel.status_changed",
    trackingNumber: "EMA-2026-000777",
    orderReference: "ORD-777",
    status: "DELIVERED",
    statusLabel: "Leveret",
    trackingUrl: "https://emakurer.dk/track/EMA-2026-000777",
    occurredAt: "2026-12-21T19:15:00Z",
    note: "Leveret ved hoveddør",
    test: false,
  };

  const denied = runWebhook({
    parameters: { webhookSecret: "whsec_ema_123" },
    headers: { "X-EMA-Webhook-Secret": "wrong" },
    body: payload,
  });
  assert.equal(denied.accepted, false);
  assert.equal(denied.reason, "INVALID_WEBHOOK_SECRET");

  const filteredOut = runWebhook({
    parameters: { statusFilter: ["CANCELLED", "DELIVERY_FAILED"] },
    body: payload,
  });
  assert.equal(filteredOut.accepted, false);
  assert.equal(filteredOut.reason, "FILTERED_BY_STATUS");

  const accepted = runWebhook({
    parameters: { webhookSecret: "whsec_ema_123", statusFilter: ["DELIVERED"] },
    headers: { "X-EMA-Webhook-Secret": "whsec_ema_123" },
    body: payload,
  });
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.output.trackingNumber, "EMA-2026-000777");
  assert.equal(accepted.output.status, "DELIVERED");
});
