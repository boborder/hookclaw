---
name: market
description: >
  Automated Polymarket trading with X402 (ERC-402) on-chain payment authentication.
  Use this skill whenever the user wants to: auto-trade or algorithmically trade on Polymarket,
  set up X402 payment-required flows for prediction market access, build bots/strategies
  for CLOB (Central Limit Order Book) markets, monitor market prices and execute conditional orders,
  or integrate on-chain payment proofs with off-chain market data. Also triggers on mentions of
  "market making", "automated trading bot", "Polymarket strategy", "prediction market automation",
  "X402", "ERC-402", "pay-to-access market data", or conditional order execution on Polygon-based
  prediction markets.
---

# Polymarket Auto-Trading with X402

Automate Polymarket CLOB trading strategies backed by X402 payment authentication.

This skill layers **X402 on-chain payment proofs** on top of `grimoire-polymarket` infrastructure
enabling pay-to-access model execution, permissioned strategy routing, and verifiable settlement.

## Architecture Overview

```
User Strategy Signal
         │
         ▼
┌─────────────────────┐
│  X402 Payment Auth  │  ──► Sign payment proof (ERC-402)
│  (on-chain settle)  │  ──► Attach `X-Payment-Proof` header
└─────────────────────┘
         │
         ▼
┌─────────────────────┐
│  Market Engine      │  ──► Fetch CLOB state / prices
│  (grimoire-polymarket) │ ──► Evaluate conditions
└─────────────────────┘
         │
         ▼
┌─────────────────────┐
│  Order Execution    │  ──► Place limit/market orders
│                      │  ──► Track fills & positions
└─────────────────────┘
```

## Runtime Prerequisites

- `grimoire` CLI installed with `polymarket` venue adapter
- `POLYMARKET_PRIVATE_KEY` (or injected via `grimoire cast` wallet)
- Wallet with USDC.e on Polygon + MATIC for gas
- For X402 flows: an X402 client capable of signing ERC-402 proofs

## When to Use This Skill

| Goal | Entry Point |
|------|-------------|
| Set up automatic buy/sell on price thresholds | `## Threshold Strategy` |
| Monitor a market and rebalance positions | `## Position Monitor` |
| Gate strategy execution behind X402 payment | `## X402 Auth Flow` |
| Query market state for signal generation | `grimoire venue polymarket search-markets` |

## X402 Auth Flow

X402 turns HTTP 402 Payment Required responses into on-chain settlement instructions.

Read [`references/x402-auth-flow.md`](references/x402-auth-flow.md) for the full protocol handshake.

Quick flow:

1. **Client** sends request to strategy endpoint (no payment proof)
2. **Server** responds `402 Payment Required` with `X402-Version`, `X402-Network`, `X402-Receiver`, `X402-Amount`, `X402-Deadline`
3. **Client** constructs ERC-402 payment proof (signs `keccak256(receiver, amount, deadline, nonce, resource)`)
4. **Client** retries with header: `X-Payment-Proof: <version>:<network>:<proof_hex>`
5. **Server** verifies on-chain or via RPC, then fulfills the request

For Polymarket integration, the strategy endpoint acts as the **resource** being gated.
Example: paying 0.01 USDC to receive a real-time `mid_price` signal for a specific `token_id`.

## Threshold Strategy

Execute orders when a market's mid-price crosses user-defined bounds.

```bash
# 1. Discover the market
grimoire venue polymarket search-markets --query "bitcoin above 100k" --open-only true --format json

# 2. Get token_id and current midpoint
grimoire venue polymarket book --token-id <TOKEN_ID> --format json

# 3. Set threshold params in env
POLY_THRESHOLD_TOKEN_ID=<TOKEN_ID>
POLY_THRESHOLD_BUY_BELOW=0.45
POLY_THRESHOLD_SELL_ABOVE=0.65
POLY_THRESHOLD_SIZE=50
POLY_THRESHOLD_SIDE_CYCLE="buy,sell"   # optional: alternate sides
```

Execution loop (read [`references/auto-trading-patterns.md`](references/auto-trading-patterns.md)):
1. Poll `mid_price` metric every N seconds
2. If `mid_price < BUY_BELOW` → place BUY limit at BUY_BELOW
3. If `mid_price > SELL_ABOVE` → place SELL limit at SELL_ABOVE
4. After fill, optionally flip side (cycle mode) or halt (oneshot mode)

## Position Monitor

Continuously track open positions and trigger rebalancing rules.

Read [`references/auto-trading-patterns.md`](references/auto-trading-patterns.md) for rebalancing patterns.

```bash
# Fetch current positions
grimoire venue polymarket data positions <ADDRESS> --format json

# Monitor loop params
POLY_MONITOR_TICK_SEC=30
POLY_REBALANCE_MAX_PCT=0.10          # rebalance if drift > 10%
POLY_REBALANCE_SLIPPAGE_BPS=50
```

## Order Execution

All orders route through `grimoire-polymarket` venue adapter.

```spell
# Limit order (GTC)
polymarket.custom(
  op="order",
  token_id="TOKEN_ID",
  price="0.55",
  size="100",
  side="BUY",
  order_type="GTC",
)

# Market order (FOK)
polymarket.custom(
  op="order",
  token_id="TOKEN_ID",
  price="0.00",
  size="100",
  side="SELL",
  order_type="FOK",
)
```

Order aliases accepted: `token`/`tokenId`, `size`/`amount`, side `BUY`/`SELL`,
type `GTC`/`GTD`/`FOK`/`FAK`.

## Risk Management

Read [`references/risk-management.md`](references/risk-management.md) for full guardrails.

Quick guards (always apply before execution):

| Guard | Env Variable | Default |
|-------|--------------|---------|
| Max position size (USD) | `POLY_RISK_MAX_POSITION_USD` | 1000 |
| Max single order size | `POLY_RISK_MAX_ORDER_SIZE` | 500 |
| Daily loss cutoff (USD) | `POLY_RISK_DAILY_CUTOFF` | 200 |
| Allowed markets (comma list) | `POLY_RISK_ALLOWLIST` | *all* |

Never execute an order if:
- Post-order position > `MAX_POSITION_USD`
- Unrealized daily loss > `DAILY_CUTOFF`
- Market is not in `ALLOWLIST`

## X402 + Polymarket Example

```bash
# Step 1: Client requests signal from gated endpoint
curl -H "Accept: application/json" \
     https://strategy.example/signal/bitcoin-above-100k
# → 402 Payment Required

# Step 2: Client pays via X402 and gets signal
export X402_PROOF=$(x402-client sign \
  --network polygon \
  --receiver 0xSTRATEGY_RECEIVER \
  --amount 1000000 \
  --resource "signal/bitcoin-above-100k" \
  --private-key $PRIVATE_KEY)

curl -H "X-Payment-Proof: $X402_PROOF" \
     -H "Accept: application/json" \
     https://strategy.example/signal/bitcoin-above-100k
# → {"token_id":"...","mid_price":0.42,"recommendation":"BUY"}

# Step 3: Execute via grimoire
grimoire venue polymarket custom op=order token_id=... price=0.42 size=100 side=BUY order_type=GTC
```

For local strategy scripts, use `scripts/market-engine.ts` boilerplate
(read [`references/auto-trading-patterns.md`](references/auto-trading-patterns.md)).

## Metric Surface

Use `mid_price` for CLOB midpoint in spells:

```spell
poly_mid = metric("mid_price", polymarket, USDC, "token_id=<clobTokenId>")
```

This skill does NOT add new metric types; it consumes the existing `grimoire-polymarket` surface.

## Commands Summary

| Task | Command |
|------|---------|
| Adapter health | `grimoire venue doctor --adapter polymarket --json` |
| Search markets | `grimoire venue polymarket search-markets --query <q> --format json` |
| CLOB book | `grimoire venue polymarket book --token-id <id> --format json` |
| Place order | `grimoire venue polymarket custom op=order ...` |
| Open orders | `grimoire venue polymarket open-orders --market <id> --format json` |
| Positions | `grimoire venue polymarket data positions <addr> --format json` |

## Automation Footprint

Scripts packaged with this skill:

- `scripts/market-engine.ts` — Boilerplate polling engine with threshold + rebalancing hooks

Run via `bun` or `tsx`. Requires `grimoire` CLI in `$PATH`.
