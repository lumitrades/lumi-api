import { describe, expect, it } from "vitest";
import { parseVet402 } from "../src/trust/evidence";
import { bodies, buildRows, csvLines, get, readSellers, type SellerRow } from "../scripts/vet402_rows";

const BASE = "eip155:8453", SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", K = "api.x.com/a";
const PROBES = "endpoint_id,resource_key,network,listed,published_verdict,last_probed_at\n";
const PURCHASES = "attempted_at,resource_key,network,status,tx_hash,http_status_paid\n";
const seller = (o: Partial<SellerRow>): SellerRow => ({
  url: `https://${K}`, network: SOL, paid_attempts_30d: 35, delivered_30d: 34, settled_not_delivered_30d: 1,
  last_attempt_at_30d: "2026-12-21T13:29:50Z", last_delivered_at_30d: "2026-12-21T13:29:50Z", last_delivered_tx_30d: "tx35", ...o,
});
const answers = (...list: [number, string, Record<string, string>?][]) => {
  const urls: string[] = [];
  const f = (async (u: any) => { urls.push(String(u)); const [status, body, headers] = list.shift()!; return new Response(body, { status, headers }); }) as typeof fetch;
  return { f, urls };
};

describe("vet402 rows", () => {
  it("reads quoted CSV fields and skips blank lines", () => {
    expect([...csvLines('a,b\r\n"1,""x""\ny",2\r\n\r\n3,4')]).toEqual([{ a: '1,"x"\ny', b: "2" }, { a: "3", b: "4" }]);
    expect([...csvLines("")]).toEqual([]);
  });

  it("sums purchases over networks and keeps the newest as the last one", () => {
    const [r, ...rest] = buildRows("", PURCHASES + [
      `2026-10-03T00:00:00Z,${K},${SOL},settle_failed,,402`, `2026-10-02T00:00:00Z,${K},${BASE},settled,0xb,400`, `2026-10-01T00:00:00Z,${K},${BASE},settled,0xa,200`,
    ].join("\n"), []);
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ k: K, l1_attempts: 3, l1_settled: 2, l1_delivered: 1, l1_last_at: "2026-10-03T00:00:00Z", l1_last_status: "settle_failed", l1_last_http: 402, l1_last_tx: null, l0_verdict: null });
  });

  it("adds a seller only when the export has no line for that resource and network", () => {
    const csv = PURCHASES + `2026-09-15T00:00:00Z,${K},${BASE},settle_failed,,402`;
    const [r] = buildRows("", csv, [seller({}), seller({ network: BASE, paid_attempts_30d: 99, delivered_30d: 99 })]);
    expect(r).toMatchObject({ l1_attempts: 36, l1_settled: 35, l1_delivered: 34, l1_last_status: "settled", l1_last_http: null, l1_last_tx: "tx35" });
    const [late] = buildRows("", csv, [seller({ last_attempt_at_30d: "2026-12-22T00:00:00Z" })]);
    expect(late).toMatchObject({ l1_last_at: "2026-12-22T00:00:00Z", l1_last_status: null, l1_last_tx: null });
  });

  it("prefers a live listing over a newer probe of a removed one", () => {
    const csv = PROBES + [`1,${K},${BASE},false,fail,2026-12-03T00:00:00Z`, `2,${K},${SOL},true,pass,2026-12-02T00:00:00Z`, `3,${K},${BASE},true,fail,2026-12-01T00:00:00Z`, `4,b.com/x,${BASE},true,pass,2026-12-01T00:00:00Z`].join("\n");
    expect(buildRows(csv, "", [])).toEqual([]);
    const rows = buildRows(csv, "", [], new Set([K, "not.in/vet402"]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ network: SOL, l0_verdict: "pass", listed: true, l1_attempts: 0 });
    // A live listing with no probe yet still wins over a removed one, in either order.
    const live = `5,${K},${SOL},true,unverified,`, gone = `6,${K},${BASE},false,pass,2026-12-03T00:00:00Z`;
    for (const lines of [[live, gone], [gone, live]]) {
      expect(buildRows(PROBES + lines.join("\n"), "", [], new Set([K]))[0]).toMatchObject({ network: SOL, l0_verdict: "unverified", l0_probed_at: null, listed: true });
    }
  });

  it("writes bodies the import route accepts", () => {
    const csv = PURCHASES + Array.from({ length: 501 }, (_, i) => `2026-10-01T00:00:00Z,h.com/${i},${BASE},settled,0xa,200`).join("\n");
    const out = bodies("2026-12-31T00:00:00Z", buildRows("", csv, []));
    expect(out.map((b) => b.rows.length)).toEqual([500, 1]);
    for (const b of out) expect(parseVet402(b, Date.parse("2027-01-01"))).toHaveLength(b.rows.length);
  });

  it("waits out a busy export, and fails on any other error or a truncated file", async () => {
    const busy = answers([503, "busy", { "retry-after": "0" }], [200, "ok"]);
    expect(await get("https://v/x", busy.f)).toBe("ok");
    expect(busy.urls).toHaveLength(2);
    await expect(get("https://v/x", answers([500, "no"]).f)).rejects.toThrow("HTTP 500");
    await expect(get("https://v/x", answers([200, "a", { "x-vet402-truncated": "true" }]).f)).rejects.toThrow("truncated");
  });

  it("follows the seller list to its last page and keeps nothing from a partial read", async () => {
    const p1 = JSON.stringify({ rows: [seller({})], next_cursor: "c 1" }), p2 = JSON.stringify({ rows: [seller({ url: "https://b.com/" })], next_cursor: null });
    const two = answers([200, p1], [200, p2]);
    expect(await readSellers(two.f)).toHaveLength(2);
    expect(two.urls[1]).toContain("&cursor=c%201");
    await expect(readSellers(answers([200, p1], [429, "slow"]).f)).rejects.toThrow("HTTP 429");
    await expect(readSellers(answers([200, '{"rows":[{"url":"https://b.com/"}]}']).f)).rejects.toThrow("unexpected shape");
  });
});
