/**
 * Incentiv Mainnet USDC over x402 (eip155:24101): Incentiv's own schemes incentiv-eoa-tx and incentiv-userop, settled by
 * Incentiv's keyless facilitator. Offered only on INCENTIV_ROUTES (default: the full vendor report).
 */
import { describe, it, expect } from "vitest";
import { createApp } from "../src/app";
import { loadConfig, INCENTIV } from "../src/config";
import { PaymentRequiredV2Schema } from "@x402/core/schemas";
import { paymentRequiredHeaderPayload, isEvmRequirement, isIncentivRequirement, INCENTIV_SETTLE_ATTEMPTS } from "../src/x402";
import { DATA, FACILITATOR, PAY_TO, NOW, happyFacilitator, jsonResponse, makeFetch, decodeB64Json, type FakeFacilitator } from "./helpers";

const INC_PAY_TO = "0x5E617bac19912e6d212CB303ae84655E9E203532";
const INC_FAC = "https://incentiv-facilitator.test";
const PAYER = "0x1111111111111111111111111111111111111111";
const TX = "0x" + "e".repeat(64);
const REPORT = "/v1/trust/vendors/heurist-mesh/report";
const ENV = {
  XRPL_NETWORK: "xrpl:1", PAY_TO, FACILITATOR_URL: FACILITATOR, DATA_BASE_URL: DATA, INVOICE_SECRET: "s3cret",
  INCENTIV_PAY_TO: INC_PAY_TO, INCENTIV_FACILITATOR_URL: INC_FAC,
};
const BASE = "http://lumi.test";

function incFacilitator(over: Partial<FakeFacilitator> = {}): FakeFacilitator {
  return {
    calls: [],
    verify: () => jsonResponse(200, { isValid: true, payer: PAYER }),
    settle: (b) => jsonResponse(200, { success: true, transaction: TX, network: b.paymentRequirements.network, payer: PAYER, amount: b.paymentRequirements.amount }),
    ...over,
  };
}

function setup(opts: { fac?: FakeFacilitator; env?: Record<string, unknown> } = {}) {
  const fac = opts.fac ?? incFacilitator();
  const xrpl = happyFacilitator();
  const base = makeFetch(xrpl);
  const headers: Headers[] = [];
  const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(INC_FAC)) {
      const path = url.slice(INC_FAC.length);
      const body = JSON.parse(String(init?.body ?? "{}"));
      fac.calls.push({ path, body });
      headers.push(new Headers(init?.headers));
      return path === "/verify" ? fac.verify(body) : fac.settle(body);
    }
    return base(input, init);
  }) as typeof fetch;
  const logs: any[] = [];
  const sales: any[] = [];
  const app = createApp({ ...ENV, ...(opts.env ?? {}) } as any, { fetch: doFetch, log: (e) => { logs.push(e); if (e.event === "sale_recorded") sales.push(e); }, now: () => NOW });
  const get = (path: string, h: Record<string, string> = {}) => app.fetch(new Request(BASE + path, { headers: h }));
  return { app, get, fac, xrpl, logs, headers };
}

const eoaPayload = (tx = "0x02f8" + "ab".repeat(90)) => ({ signedTransaction: tx });
const userOpPayload = (hash = "0x" + "1".repeat(64)) => ({
  userOperation: { sender: PAYER, nonce: "0x1", callData: "0xdeadbeef", callGasLimit: "0x1", verificationGasLimit: "0x1", preVerificationGas: "0x1", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", signature: "0x" + "22".repeat(65) },
  userOpHash: hash,
  paymentId: "0x" + "3".repeat(64),
  validUntil: Math.floor(NOW / 1000) + 120,
});
const header = (accepted: any, payload: Record<string, unknown>) =>
  Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload })).toString("base64");
const offer = (body: any, scheme: "incentiv-eoa-tx" | "incentiv-userop") => body.accepts.find((a: any) => a.scheme === scheme);

describe("Incentiv config", () => {
  it("is off without INCENTIV_PAY_TO or with ACCEPT_INCENTIV_USDC=false; vendor_report only by default; Base USD prices", () => {
    expect(loadConfig({ XRPL_NETWORK: "xrpl:1", PAY_TO }).incentiv).toBeUndefined();
    expect(loadConfig({ ...ENV, ACCEPT_INCENTIV_USDC: "false" } as any).incentiv).toBeUndefined();
    const c = loadConfig({ ...ENV, EVM_PAY_TO: INC_PAY_TO } as any);
    expect(c.incentiv).toMatchObject({
      network: "eip155:24101", asset: "0x16e43840d8D79896A389a3De85aB0B0210C05685", decimals: 6, payTo: INC_PAY_TO,
      entryPoint: "0x3eC61c5633BBD7Afa9144C6610930489736a72d4", facilitatorUrl: INC_FAC, routes: ["vendor_report"],
    });
    expect(c.incentiv!.prices).toEqual(c.evm!.prices);
    expect(c.incentiv!.amounts).toEqual(c.evm!.amounts);
    expect(c.incentiv!.amounts.vendor_report).toBe("20000");
    expect(loadConfig({ ...ENV, INCENTIV_FACILITATOR_URL: undefined } as any).incentiv!.facilitatorUrl).toBe("https://x402.incentiv.io");
    expect(loadConfig({ ...ENV, INCENTIV_ROUTES: "vendor_report,verdict" } as any).incentiv!.routes).toEqual(["vendor_report", "verdict"]);
    expect(() => loadConfig({ ...ENV, INCENTIV_ROUTES: "nope" } as any)).toThrow(/INCENTIV_ROUTES/);
    expect(() => loadConfig({ ...ENV, INCENTIV_PAY_TO: "rNotEvm" } as any)).toThrow(/INCENTIV_PAY_TO/);
    expect(() => loadConfig({ ...ENV, INCENTIV_PAY_TO: "0x" + "0".repeat(40) } as any)).toThrow(/INCENTIV_PAY_TO/);
  });

  it("the production wrangler.toml offers it on the vendor report with Lumi's EVM receiving address", async () => {
    const { readFileSync } = await import("node:fs");
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    const prod = toml.split("[env.testnet")[0];
    expect(prod).toMatch(/^INCENTIV_PAY_TO = "0x5E617bac19912e6d212CB303ae84655E9E203532"/m);
    expect(prod).toMatch(/^INCENTIV_ROUTES = "vendor_report"/m);
    expect(prod).toMatch(/^INCENTIV_FACILITATOR_URL = "https:\/\/x402\.incentiv\.io"/m);
  });

  it("Incentiv requirements are never treated as Base EIP-3009 requirements", () => {
    expect(isIncentivRequirement({ network: "eip155:24101", scheme: "incentiv-eoa-tx" })).toBe(true);
    expect(isEvmRequirement({ network: "eip155:24101", scheme: "incentiv-userop" })).toBe(false);
    expect(isEvmRequirement({ network: "eip155:8453", scheme: "exact" })).toBe(true);
    expect(isIncentivRequirement({ network: "eip155:8453", scheme: "exact" })).toBe(false);
  });
});

describe("Incentiv 402 offer", () => {
  it("adds incentiv-eoa-tx and incentiv-userop USDC entries last on the vendor report, schema-valid, header = body", async () => {
    const { get } = setup();
    const r = await get(REPORT);
    expect(r.status).toBe(402);
    const body = await r.json();
    expect(PaymentRequiredV2Schema.safeParse(body).success).toBe(true);
    expect(decodeB64Json(r.headers.get("PAYMENT-REQUIRED"))).toEqual(paymentRequiredHeaderPayload(body));
    const invoiceId = body.accepts[0].extra.invoiceId;
    const n = body.accepts.length;
    expect(body.accepts.slice(n - 2)).toEqual([
      { scheme: "incentiv-eoa-tx", network: "eip155:24101", amount: "20000", asset: INCENTIV.asset, payTo: INC_PAY_TO, maxTimeoutSeconds: 300, extra: { invoiceId, symbol: "USDC", decimals: 6 } },
      { scheme: "incentiv-userop", network: "eip155:24101", amount: "20000", asset: INCENTIV.asset, payTo: INC_PAY_TO, maxTimeoutSeconds: 300, extra: { entryPoint: INCENTIV.entryPoint, invoiceId, symbol: "USDC", decimals: 6 } },
    ]);
    // XRPL options stay first and unchanged (Incentiv only appends)
    expect(body.accepts[0].network).toBe("xrpl:1");
    expect(body.how_to_pay).toBeUndefined(); // Base pay-in-10-lines pointer is not triggered by an eip155 Incentiv entry
  });

  it("is not offered on routes outside INCENTIV_ROUTES", async () => {
    const { get } = setup();
    const body = await (await get("/v1/verdict?url=https://a.example/x")).json();
    expect(body.accepts.some((a: any) => a.network === "eip155:24101")).toBe(false);
  });

  it("keeps the PAYMENT-REQUIRED header under the soft limit with Base, Stellar and Incentiv all on", async () => {
    const { get } = setup({ env: { EVM_PAY_TO: INC_PAY_TO, STELLAR_PAY_TO: "GCKTH26VNR4H4WLCXS5DX6563XRQQXWP5QKQWFD6CHOGTZJ2N5GKBU2L", STELLAR_FACILITATOR_API_KEY: "k", EVM_CDP_ONLY_ROUTES: "none" } });
    const r = await get(REPORT);
    const body = await r.json();
    expect(body.accepts[0].network).toBe("eip155:8453");
    expect(body.accepts.slice(-2).map((a: any) => a.scheme)).toEqual(["incentiv-eoa-tx", "incentiv-userop"]);
    expect(r.headers.get("PAYMENT-REQUIRED")!.length).toBeLessThan(8400);
  });

  it("lists Incentiv in the API index payment networks", async () => {
    const { get } = setup();
    const txt = JSON.stringify(await (await get("/")).json());
    expect(txt).toContain("eip155:24101");
    expect(txt).toContain("incentiv-userop");
  });
});

describe("Incentiv payment flow", () => {
  for (const scheme of ["incentiv-eoa-tx", "incentiv-userop"] as const) {
    it(`${scheme}: verify + settle at the Incentiv facilitator (no auth header), serves the report with an Incentiv receipt`, async () => {
      const { get, fac, xrpl, logs, headers } = setup();
      const body = await (await get(REPORT)).json();
      const o = offer(body, scheme);
      const r = await get(REPORT, { "PAYMENT-SIGNATURE": header(o, scheme === "incentiv-eoa-tx" ? eoaPayload() : userOpPayload()) });
      expect(r.status).toBe(200);
      expect(xrpl.calls).toHaveLength(0);
      expect(fac.calls.map((c) => c.path)).toEqual(["/verify", "/settle"]);
      expect(headers.every((h) => h.get("Authorization") === null)).toBe(true);
      expect(fac.calls[0].body.x402Version).toBe(2);
      expect(fac.calls[0].body.paymentRequirements).toEqual(o);
      expect(fac.calls[0].body.paymentPayload.accepted).toEqual(o);
      const out = await r.json();
      expect(out.payment).toEqual({
        transaction: TX, network: "eip155:24101", payer: PAYER, asset: "USDC", amount: "0.02", amount_atomic: "20000",
        token: INCENTIV.asset, scheme, explorer: `https://explorer.incentiv.io/tx/${TX}`,
      });
      expect(decodeB64Json(r.headers.get("PAYMENT-RESPONSE"))).toMatchObject({ success: true, transaction: TX, network: "eip155:24101" });
      expect(logs.find((l) => l.event === "x402_settled")).toMatchObject({ network: "eip155:24101", facilitator: "incentiv", scheme });
    });
  }

  it("refuses a replayed header and the same signed payment against a fresh invoice", async () => {
    const { get, fac } = setup();
    const first = await (await get(REPORT)).json();
    const h = header(offer(first, "incentiv-eoa-tx"), eoaPayload());
    expect((await get(REPORT, { "PAYMENT-SIGNATURE": h })).status).toBe(200);
    const replay = await get(REPORT, { "PAYMENT-SIGNATURE": h });
    expect(replay.status).toBe(402);
    expect((await replay.json()).error).toBe("invoice_already_used");
    const second = await (await get(REPORT)).json();
    const again = await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(second, "incentiv-eoa-tx"), eoaPayload()) });
    expect(again.status).toBe(402);
    expect((await again.json()).error).toBe("authorization_already_used");
    // same for a user operation (keyed by userOpHash)
    const third = await (await get(REPORT)).json();
    expect((await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(third, "incentiv-userop"), userOpPayload()) })).status).toBe(200);
    const fourth = await (await get(REPORT)).json();
    const again2 = await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(fourth, "incentiv-userop"), userOpPayload()) });
    expect((await again2.json()).error).toBe("authorization_already_used");
    expect(fac.calls.filter((c) => c.path === "/settle")).toHaveLength(2);
  });

  it("re-quotes tampered offers and malformed payloads without calling the facilitator", async () => {
    const { get, fac } = setup();
    const body = await (await get(REPORT)).json();
    const eoa = offer(body, "incentiv-eoa-tx");
    const uo = offer(body, "incentiv-userop");
    const cases: [any, Record<string, unknown>, string][] = [
      [{ ...eoa, amount: "1" }, eoaPayload(), "payment_requirements_mismatch"],
      [{ ...eoa, payTo: PAYER }, eoaPayload(), "payment_requirements_mismatch"],
      [{ ...uo, extra: { ...uo.extra, entryPoint: PAYER } }, userOpPayload(), "payment_requirements_mismatch"],
      [{ ...eoa, scheme: "exact" }, eoaPayload(), "payment_requirements_mismatch"],
      [eoa, { signedTransaction: "0x01abcdef0123456789abcdef" }, "invalid_incentiv_payload"],
      [eoa, userOpPayload(), "invalid_incentiv_payload"],
      [uo, { ...userOpPayload(), userOpHash: "0x12" }, "invalid_incentiv_payload"],
      [uo, eoaPayload(), "invalid_incentiv_payload"],
    ];
    for (const [acc, pl, err] of cases) {
      const r = await get(REPORT, { "PAYMENT-SIGNATURE": header(acc, pl) });
      expect(r.status).toBe(402);
      expect((await r.json()).error).toBe(err);
    }
    // a different case of the same payTo / asset is the same offer (EVM addresses are case-insensitive)
    const lc = await get(REPORT, { "PAYMENT-SIGNATURE": header({ ...eoa, payTo: INC_PAY_TO.toLowerCase(), asset: INCENTIV.asset.toLowerCase() }, eoaPayload()) });
    expect(lc.status).toBe(200);
    expect(fac.calls.map((c) => c.path)).toEqual(["/verify", "/settle"]);
  });

  it("maps verify failures: invalid = re-quote, facilitator down = 503 not charged, odd answer = 502", async () => {
    const inval = setup({ fac: incFacilitator({ verify: () => jsonResponse(200, { isValid: false, invalidReason: "insufficient_funds", invalidMessage: "USDC balance 0 is below 20000" }) }) });
    const b = await (await inval.get(REPORT)).json();
    const r = await inval.get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b, "incentiv-eoa-tx"), eoaPayload()) });
    expect(r.status).toBe(402);
    expect((await r.json()).error).toBe("verify_failed:insufficient_funds");
    expect(inval.fac.calls.map((c) => c.path)).toEqual(["/verify"]);

    const down = setup({ fac: incFacilitator({ verify: () => new Response("x", { status: 503 }) }) });
    const b2 = await (await down.get(REPORT)).json();
    const r2 = await down.get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b2, "incentiv-eoa-tx"), eoaPayload()) });
    expect(r2.status).toBe(503);
    expect(await r2.json()).toMatchObject({ error: "facilitator_unavailable", settlementAttempted: false });

    const bad = setup({ fac: incFacilitator({ verify: () => jsonResponse(400, { error: "unsupported_scheme" }) }) });
    const b3 = await (await bad.get(REPORT)).json();
    const r3 = await bad.get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b3, "incentiv-eoa-tx"), eoaPayload()) });
    expect(r3.status).toBe(502);
    expect(await r3.json()).toMatchObject({ error: "invalid_verify_response", settlementAttempted: false });
  });

  it("retries settle once with the same payload after settle_timeout and serves on success", async () => {
    let n = 0;
    const fac = incFacilitator({
      settle: (b) => (++n === 1
        ? jsonResponse(200, { success: false, errorReason: "settle_timeout", transaction: "", network: "eip155:24101" })
        : jsonResponse(200, { success: true, transaction: TX, network: b.paymentRequirements.network, payer: PAYER })),
    });
    const { get } = setup({ fac });
    const b = await (await get(REPORT)).json();
    const r = await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b, "incentiv-userop"), userOpPayload()) });
    expect(r.status).toBe(200);
    const settles = fac.calls.filter((c) => c.path === "/settle");
    expect(settles).toHaveLength(2);
    expect(settles[1].body).toEqual(settles[0].body);
  });

  it("an unknown settle outcome is 409 settlement_status_unknown (never a fresh quote, never served)", async () => {
    for (const settle of [
      () => jsonResponse(200, { success: false, errorReason: "settle_timeout", transaction: "", network: "eip155:24101" }),
      () => jsonResponse(200, { success: false, errorReason: "already_settling", transaction: "", network: "eip155:24101" }),
      () => new Response("x", { status: 500 }),
      () => jsonResponse(200, { success: true, transaction: "", network: "eip155:24101" }),
    ]) {
      const fac = incFacilitator({ settle });
      const { get } = setup({ fac });
      const b = await (await get(REPORT)).json();
      const r = await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b, "incentiv-eoa-tx"), eoaPayload()) });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ error: "settlement_status_unknown", settlementAttempted: true });
      expect(fac.calls.filter((c) => c.path === "/settle").length).toBeLessThanOrEqual(INCENTIV_SETTLE_ATTEMPTS);
    }
  });

  it("a definite settle refusal re-quotes (not charged)", async () => {
    const fac = incFacilitator({ settle: () => jsonResponse(200, { success: false, errorReason: "nonce_used", transaction: "", network: "eip155:24101" }) });
    const { get } = setup({ fac });
    const b = await (await get(REPORT)).json();
    const r = await get(REPORT, { "PAYMENT-SIGNATURE": header(offer(b, "incentiv-eoa-tx"), eoaPayload()) });
    expect(r.status).toBe(402);
    expect((await r.json()).error).toBe("settle_failed:nonce_used");
    expect(fac.calls.filter((c) => c.path === "/settle")).toHaveLength(1);
  });
});
