/**
 * Builds the bodies for POST /v1/trust/catalog/evidence/vet402 from vet402's public files (CC BY 4.0, no key needed).
 *
 *   npx tsx scripts/vet402_rows.ts [--keys <file>] > rows.jsonl      one body per line, at most 500 rows each
 *   LUMI_OWNER_KEY=... npx tsx scripts/vet402_rows.ts --post <base>  sends the same bodies to <base>
 *
 * --keys takes one resource_key per line (host + path, no scheme) and keeps only those resources, with or without a purchase.
 * Without it, every resource vet402 has tried to buy is written, except keys over 500 characters, which the import route refuses.
 * Rows are upserts, so if a POST fails midway, run it again.
 * If a file cannot be read in full, nothing is written or sent.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://vet402.com/api/v1";
export const PROBES_URL = `${API}/observatory/l0/export.csv`; // latest free probe of each listing
export const PURCHASES_URL = `${API}/observatory/export.csv?days=366`; // one line per purchase attempt
export const SELLERS_URL = `${API}/delivery/sellers.json?window_days=30`; // paged, see readSellers
const MAX_ROWS = 500;
const MAX_TRIES = 6;

export interface SellerRow {
  url: string; network: string; paid_attempts_30d: number; delivered_30d: number; settled_not_delivered_30d: number;
  last_attempt_at_30d: string | null; last_delivered_at_30d: string | null; last_delivered_tx_30d: string | null;
}
export interface EvidenceRow {
  k: string; network: string | null; l0_verdict: string | null; l0_probed_at: string | null; listed: boolean | null;
  l1_attempts: number; l1_settled: number; l1_delivered: number;
  l1_last_at: string | null; l1_last_status: string | null; l1_last_http: number | null; l1_last_tx: string | null;
}
type Line = Record<string, string>;

/** CSV with a header line. Quoted fields may hold commas, quotes and newlines. */
export function* csvLines(text: string): Generator<Line> {
  let header: string[] | null = null, row: string[] = [], field = "", quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted && c !== undefined) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === undefined) {
      row.push(field.replace(/\r$/, "")); field = "";
      if (row.length > 1 || row[0]) {
        if (header) yield Object.fromEntries(header.map((h, n) => [h, row[n] ?? ""]));
        else header = row;
      }
      row = [];
    } else field += c;
  }
}

const time = (s: string | null | undefined) => Date.parse(s ?? "") || 0;
const pair = (k: string, network: string) => `${k} ${network}`;
const keyOf = (url: string) => { const u = new URL(url); return u.host + u.pathname.replace(/\/$/, ""); };

export function buildRows(probesCsv: string, purchasesCsv: string, sellers: SellerRow[], keys?: Set<string>): EvidenceRow[] {
  const rows = new Map<string, EvidenceRow>();
  const wanted = (k: string) => !!k && k.length <= 500 && (!keys || keys.has(k));
  const rowFor = (k: string) => {
    let r = rows.get(k);
    if (!r) rows.set(k, r = {
      k, network: null, l0_verdict: null, l0_probed_at: null, listed: null, l1_attempts: 0, l1_settled: 0, l1_delivered: 0,
      l1_last_at: null, l1_last_status: null, l1_last_http: null, l1_last_tx: null,
    });
    return r;
  };

  const exported = new Set<string>();
  for (const p of csvLines(purchasesCsv)) {
    const k = p.resource_key!;
    if (!wanted(k)) continue;
    exported.add(pair(k, p.network!));
    const r = rowFor(k), settled = p.status === "settled", http = p.http_status_paid ? Number(p.http_status_paid) : null;
    r.l1_attempts++;
    if (settled) r.l1_settled++;
    if (settled && http !== null && http >= 200 && http < 300) r.l1_delivered++;
    if (time(p.attempted_at) > time(r.l1_last_at)) {
      Object.assign(r, { l1_last_at: p.attempted_at, l1_last_status: p.status, l1_last_http: http, l1_last_tx: settled && p.tx_hash ? p.tx_hash : null });
    }
  }

  // vet402 keeps some repeat purchases out of the purchase export and counts them only in the seller list, for the last 30 days.
  // Add a seller only when the export has no line for that resource and network, so nothing is counted twice.
  for (const s of sellers) {
    const k = keyOf(s.url);
    if (!wanted(k) || !s.paid_attempts_30d || exported.has(pair(k, s.network))) continue;
    const r = rowFor(k), lastDelivered = s.last_delivered_at_30d === s.last_attempt_at_30d;
    r.l1_attempts += s.paid_attempts_30d;
    r.l1_settled += s.delivered_30d + s.settled_not_delivered_30d;
    r.l1_delivered += s.delivered_30d;
    if (time(s.last_attempt_at_30d) > time(r.l1_last_at)) {
      Object.assign(r, { l1_last_at: s.last_attempt_at_30d, l1_last_status: lastDelivered ? "settled" : null, l1_last_http: null, l1_last_tx: lastDelivered ? s.last_delivered_tx_30d : null });
    }
  }

  // One resource can be listed on several networks. Prefer a live listing, then the newest probe.
  for (const p of csvLines(probesCsv)) {
    const k = p.resource_key!;
    if (!wanted(k) || (!keys && !rows.has(k))) continue;
    const r = rowFor(k), listed = p.listed === "true";
    if (r.listed !== null && (r.listed && !listed || r.listed === listed && time(p.last_probed_at) <= time(r.l0_probed_at))) continue;
    Object.assign(r, { network: p.network || null, l0_verdict: p.published_verdict || null, l0_probed_at: p.last_probed_at || null, listed });
  }
  return [...rows.values()].sort((a, b) => (a.k < b.k ? -1 : 1));
}

export function bodies(retrievedAt: string, rows: EvidenceRow[]) {
  const out: { retrieved_at: string; rows: EvidenceRow[] }[] = [];
  for (let i = 0; i < rows.length; i += MAX_ROWS) out.push({ retrieved_at: retrievedAt, rows: rows.slice(i, i + MAX_ROWS) });
  return out;
}

/** vet402 serves one CSV export at a time and answers 503 with Retry-After while another one runs. */
export async function get(url: string, fetchFn: typeof fetch = fetch): Promise<string> {
  for (let n = 1; ; n++) {
    const res = await fetchFn(url);
    if (res.ok) {
      if (res.headers.get("x-vet402-truncated") === "true") throw new Error(`GET ${url}: the file is truncated`);
      return res.text();
    }
    if (res.status !== 503 || n === MAX_TRIES) throw new Error(`GET ${url}: HTTP ${res.status}`);
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 10) * 1000));
  }
}

export async function readSellers(fetchFn: typeof fetch = fetch): Promise<SellerRow[]> {
  const out: SellerRow[] = [];
  for (let cursor: string | null = null; ; ) {
    const page: any = JSON.parse(await get(SELLERS_URL + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""), fetchFn));
    if (!Array.isArray(page.rows) || page.rows.some((r: any) => typeof r.paid_attempts_30d !== "number")) throw new Error(`GET ${SELLERS_URL}: unexpected shape`);
    out.push(...page.rows);
    cursor = page.next_cursor ?? null;
    if (!cursor) return out;
  }
}

async function main(args: string[]) {
  const opt: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--keys", "--post"].includes(args[i]!) || !args[i + 1]) throw new Error("usage: vet402_rows.ts [--keys <file>] [--post <base>]");
    opt[args[i]!] = args[i + 1]!;
  }
  const ownerKey = process.env.LUMI_OWNER_KEY;
  if (opt["--post"] && !ownerKey) throw new Error("--post needs LUMI_OWNER_KEY");
  const keys = opt["--keys"] ? new Set(readFileSync(opt["--keys"], "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) : undefined;

  const retrievedAt = new Date().toISOString();
  const probes = await get(PROBES_URL), purchases = await get(PURCHASES_URL), sellers = await readSellers();
  const rows = buildRows(probes, purchases, sellers, keys);
  for (const body of bodies(retrievedAt, rows)) {
    if (!opt["--post"]) { console.log(JSON.stringify(body)); continue; }
    const res = await fetch(`${opt["--post"].replace(/\/$/, "")}/v1/trust/catalog/evidence/vet402`, {
      method: "POST", headers: { Authorization: `Bearer ${ownerKey}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST: HTTP ${res.status}`);
  }
  console.error(`${rows.length} resources, retrieved ${retrievedAt}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
}
