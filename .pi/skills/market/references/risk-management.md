---
title: Risk Management for Automated Polymarket Trading
impact: HIGH
tags: [risk, trading, polymarket, guardrails, limits]
---

# Risk Management for Automated Polymarket Trading

Mandatory guards for any automated Polymarket strategy. Apply these before every order.

## Position Limits

### Max Position Size

```typescript
const MAX_POSITION_USD = Number(process.env.POLY_RISK_MAX_POSITION_USD || 1000);

async function checkPositionLimit(tokenId: string, side: "BUY" | "SELL", size: number, price: number) {
  const positions = await getPositions(ADDRESS);
  const currentTokenPosition = positions.find(p => p.token_id === tokenId)?.value || 0;
  const projected = side === "BUY" ? currentTokenPosition + size * price : currentTokenPosition;

  if (projected > MAX_POSITION_USD) {
    throw new Error(`Position limit exceeded: ${projected} > ${MAX_POSITION_USD}`);
  }
}
```

### Max Order Size

```typescript
const MAX_ORDER_SIZE = Number(process.env.POLY_RISK_MAX_ORDER_SIZE || 500);

function checkOrderSize(size: number, price: number) {
  if (size * price > MAX_ORDER_SIZE) {
    throw new Error(`Order size ${size * price} exceeds max ${MAX_ORDER_SIZE}`);
  }
}
```

## Daily Loss Cutoff

Track realized PnL per calendar day and halt trading if losses exceed threshold.

```typescript
const DAILY_CUTOFF = Number(process.env.POLY_RISK_DAILY_CUTOFF || 200);

async function checkDailyCutoff() {
  const today = new Date().toISOString().slice(0, 10);
  const dailyPnL = await getDailyPnL(ADDRESS, today);
  if (dailyPnL < -DAILY_CUTOFF) {
    throw new Error(`Daily loss cutoff reached: ${dailyPnL} < -${DAILY_CUTOFF}`);
  }
}
```

Implementation options:
- `grimoire venue polymarket data trades <ADDRESS>` → sum fees and realized PnL client-side
- Or maintain a local ledger keyed by day

## Market Allowlist

Only trade approved markets. Prevents accidentally trading illiquid or unknown markets.

```typescript
const ALLOWLIST = (process.env.POLY_RISK_ALLOWLIST || "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

function checkAllowlist(conditionId: string) {
  if (ALLOWLIST.length > 0 && !ALLOWLIST.includes(conditionId)) {
    throw new Error(`Market ${conditionId} not in allowlist`);
  }
}
```

## Spread Guard

Don't trade if the spread is too wide (indicates low liquidity or stale book).

```typescript
const MAX_SPREAD_BPS = Number(process.env.POLY_RISK_MAX_SPREAD_BPS || 500); // 5%

async function checkSpread(tokenId: string) {
  const book = await getOrderBook(tokenId);
  const bestBid = book.bids[0]?.price || 0;
  const bestAsk = book.asks[0]?.price || 0;
  if (bestAsk <= 0) return; // empty book
  const spreadBps = ((bestAsk - bestBid) / bestAsk) * 10000;
  if (spreadBps > MAX_SPREAD_BPS) {
    throw new Error(`Spread too wide: ${spreadBps} bps > ${MAX_SPREAD_BPS}`);
  }
}
```

## Duplicate Order Prevention

Don't place identical or near-identical orders while one is already resting.

```typescript
async function hasRestingOrder(tokenId: string, side: "BUY" | "SELL", price: number, tolerance = 0.01) {
  const openOrders = await getOpenOrders(tokenId);
  return openOrders.some(o =>
    o.side === side && Math.abs(o.price - price) <= tolerance
  );
}
```

## Cooldown Between Orders

Prevent rapid-fire ordering (rate limiting + gas waste).

```typescript
const ORDER_COOLDOWN_MS = Number(process.env.POLY_RISK_ORDER_COOLDOWN_MS || 5000);
const lastOrderAt: Record<string, number> = {};

function checkCooldown(tokenId: string) {
  const last = lastOrderAt[tokenId] || 0;
  if (Date.now() - last < ORDER_COOLDOWN_MS) {
    throw new Error(`Cooldown active for ${tokenId}`);
  }
  lastOrderAt[tokenId] = Date.now();
}
```

## Pre-Flight Checklist

Every order MUST run through this checklist in order:

1. ✅ `checkAllowlist(conditionId)` — market is approved
2. ✅ `checkDailyCutoff()` — daily PnL within bounds
3. ✅ `checkSpread(tokenId)` — book is liquid enough
4. ✅ `checkPositionLimit(tokenId, side, size, price)` — post-order position OK
5. ✅ `checkOrderSize(size, price)` — single order within max
6. ✅ `checkCooldown(tokenId)` — not ordering too fast
7. ✅ `hasRestingOrder(tokenId, side, price)` — no duplicate resting orders

Only after all 7 pass should `grimoire venue polymarket custom op=order` be called.

## Emergency Stop

Expose a kill switch that immediately cancels all open orders and stops the engine.

```bash
# Cancel all orders across all tracked markets
grimoire venue polymarket custom op=cancel_all
```

Use a file-based sentinel:

```typescript
function isEmergencyStopped(): boolean {
  try {
    return require("fs").existsSync("/tmp/poly-stop");
  } catch { return false; }
}
```

Touch `/tmp/poly-stop` to halt all strategies on the next tick.
