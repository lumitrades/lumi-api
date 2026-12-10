# Incentiv Mainnet USDC (x402)

Status: built on branch `incentiv-usdc-2026-12-10`, **not deployed**. Deploying needs the owner's yes.

## What it does
The full vendor report (`GET /v1/trust/vendors/{id}/report`, $0.02) also accepts USDC on Incentiv Mainnet.
Its 402 gains two entries at the end of `accepts[]` (same invoice as every other option):

| scheme | extra |
| --- | --- |
| `incentiv-eoa-tx` | `{ invoiceId, symbol: "USDC", decimals: 6 }` |
| `incentiv-userop` | `{ entryPoint: "0x3eC61c5633BBD7Afa9144C6610930489736a72d4", invoiceId, symbol: "USDC", decimals: 6 }` |

Both: `network: "eip155:24101"`, `asset: "0x16e43840d8D79896A389a3De85aB0B0210C05685"`, `amount: "20000"` (0.02 USDC, 6 decimals),
`payTo: INCENTIV_PAY_TO`, `maxTimeoutSeconds: 300` (the facilitator's cap).

## Why not `exact`
USDC on Incentiv implements neither EIP-3009 nor EIP-2612, and Permit2's proxy does not run on Incentiv's EVM, so Incentiv
publishes its own x402 v2 schemes. Both are a direct USDC `transfer` by the payer (EOA transaction, or smart-account user operation).

## Settlement
`src/x402.ts` `requireIncentivPayment`: POST `${INCENTIV_FACILITATOR_URL}/verify`, claim the invoice and the signed payment once
(sha256 of the signed tx, or the userOpHash), POST `/settle`, serve only on `success: true`. No API key (the facilitator is keyless,
charges no processing fee, and the buyer pays network gas). `settle_timeout` / `settle_unrecorded` are retried once with the same
payload (the spec says to retry, never re-sign); a still-unknown outcome is 409 `settlement_status_unknown`.

## Config (wrangler.toml [vars])
- `INCENTIV_PAY_TO` (unset = off), `INCENTIV_FACILITATOR_URL` (default https://x402.incentiv.io),
  `INCENTIV_ROUTES` (default `vendor_report`), `ACCEPT_INCENTIV_USDC` ("false" = off),
  `PRICE_<ROUTE>_INCENTIV_USDC` (falls back to the Base/USDC price).

## Sources
- https://incentiv.io/docs/developers/x402.html (chain 24101, `eip155:24101`, USDC address, 6 decimals, schemes)
- https://github.com/IncentivNetwork/incentiv-x402-public/blob/4e3feeec41c88130100b25467c850e168dd771fe/docs/SPEC.md
- https://x402.incentiv.io/docs/api and https://x402.incentiv.io/supported
- https://incentiv.io/docs/developers/network_config.html (RPC, explorer)
