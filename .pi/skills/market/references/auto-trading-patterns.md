---
title: Automated Trading Patterns for Polymarket
impact: HIGH
tags: [automation, trading, strategy, polymarket, clob]
---

# Automated Trading Patterns for Polymarket

Reusable execution patterns for Polymarket CLOB automation via `grimoire-polymarket`.

## Threshold Strategy (Mean Reversion / Breakout)

Execute when `mid_price` crosses predefined boundaries.

### Parameters

```bash
POLY_THRESHOLD_TOKEN_ID=<clob_token_id>
POLY_THRESHOLD_BUY_BELOW=0.35      # buy when mid < 0.35
POLY_THRESHOLD_SELL_ABOVE=0.70     # sell when mid > 0.70
POLY_THRESHOLD_SIZE=50             # order size in outcome tokens
POLY_THRESHOLD_ORDER_TYPE=GTC      # GTC = limit, FOK = market
POLY_THRESHOLD_MODE=oneshot        # oneshot | cycle
```

### Execution Logic

```typescript
// Poll interval (seconds)
const TICK = 15;

async function thresholdStrategy() {
  const mid = await getMidPrice(TOKEN_ID);

  if (mid < BUY_BELOW && hasNoOpenBuy(TOKEN_ID)) {
    await placeOrder({ token_id: TOKEN_ID, side: "BUY", price: BUY_BELOW, size: SIZE, order_type: ORDER_TYPE });
  }

  if (mid > SELL_ABOVE && hasNoOpenSell(TOKEN_ID)) {
    await placeOrder({ token_id: TOKEN_ID, side: "SELL", price: SELL_ABOVE, size: SIZE, order_type: ORDER_TYPE });
  }

  if (MODE === "cycle") {
    // After a fill on one side, reset to monitor the opposite
    await waitForFillAndFlipSide();
  }
}
```

### Considerations

- `oneshot`: executes once per threshold breach, then halts. Good for single-event bets.
- `cycle`: after a BUY fills, monitor for SELL threshold and vice versa. Good for swing trading within a range.
- Use `GTC` + limit price to avoid slippage. Use `FOK` only if you must fill immediately.

## Spreed Capture (Market Making Lite)

Place passive orders on both sides of the book within the spread.

### Parameters

```bash
POLY_MM_TOKEN_ID=<id>
POLY_MM_SIZE=25
POLY_MM_DEFAULT_SPREAD=0.02        # $0.02 around mid
POLY_MM_MIN_SPREAD=0.01
POLY_MM_MAX_ORDERS_PER_SIDE=2
```

### Execution Logic

```typescript
async function spreadCapture() {
  const { best_bid, best_ask } = await getTopOfBook(TOKEN_ID);
  const mid = (best_bid + best_ask) / 2;
  const half_spread = Math.min((best_ask - best_bid) / 4, DEFAULT_SPREAD / 2);

  // Cancel stale resting orders
  await cancelOpenOrders(TOKEN_ID);

  // Bid at mid - half_spread
  await placeOrder({ side: "BUY",  price: round(mid - half_spread, TICK_SIZE), size: SIZE });
  // Ask at mid + half_spread
  await placeOrder({ side: "SELL", price: round(mid + half_spread, TICK_SIZE), size: SIZE });
}
```

### Considerations

- Polymarket has neg-risk markets where both sides can settle to $1. Factor this into PnL.
- Cancel/replace too aggressively and you'll burn gas + API rate limits. Use a minimum time-between-orders guard.

## Position Rebalancer

Track target allocation vs. actual, trade the delta.

### Parameters

```bash
POLY_REB_TARGET_BULLISH=0.60       # target 60% long
POLY_REB_TOLERANCE=0.05            # rebalance if drift > 5%
POLY_REB_CHECK_INTERVAL_SEC=300
```

### Execution Logic

```typescript
async function rebalance() {
  const positions = await getPositions(ADDRESS);
  const totalValue = positions.reduce((s, p) => s + p.value, 0);
  const bullishPct = positions.find(p => p.outcome === "Yes")?.value / totalValue || 0;

  const drift = bullishPct - TARGET_BULLISH;

  if (Math.abs(drift) > TOLERANCE) {
    const deltaUSD = totalValue * Math.abs(drift);
    const side = drift < 0 ? "BUY" : "SELL";
    const token = await getTokenIdForOutcome("Yes");
    const price = await getMidPrice(token);
    const size = Math.floor(deltaUSD / price);

    await placeOrder({ token_id: token, side, price, size, order_type: "FOK" });
  }
}
```

### Considerations

- `FOK` for rebalancing so you don't leave partial fills hanging.
- Account for open orders in position calculations (they're not yet positions).
- Run during liquid hours; illiquid markets can have wide spreads that make rebalancing expensive.

## Event-Driven Executor

React to off-chain events (news, oracle updates, social sentiment) by pulling a fresh signal
through an X402-gated endpoint then executing.

### Flow

```
Event trigger (news API, Discord bot, cron)
         │
         ▼
  Fetch signal from X402 endpoint
         │
         ▼
  Parse recommendation (BUY / SELL / HOLD / target_price)
         │
         ▼
  Validate against risk guards
         │
         ▼
  Execute via grimoire-polymarket
```

### Parameters

```bash
POLY_EVENT_SIGNAL_URL=https://strategy.example/signal
POLY_EVENT_X402_RECEIVER=0x...
POLY_EVENT_POLL_INTERVAL=60
```

## Polling & Execution Utilities

### Order Helpers

```typescript
async function placeOrder(args: {
  token_id: string;
  side: "BUY" | "SELL";
  price: number;
  size: number;
  order_type: "GTC" | "GTD" | "FOK" | "FAK";
}) {
  const { execSync } = require("child_process");
  const cmd = [
    "grimoire", "venue", "polymarket", "custom",
    `op=order`,
    `token_id=${args.token_id}`,
    `price=${args.price}`,
    `size=${args.size}`,
    `side=${args.side}`,
    `order_type=${args.order_type}`,
    "--format", "json"
  ].join(" ");
  return JSON.parse(execSync(cmd, { encoding: "utf-8" }));
}

async function getMidPrice(tokenId: string): Promise<number> {
  const { execSync } = require("child_process");
  const cmd = `grimoire venue polymarket midpoint --token-id ${tokenId} --format json`;
  const out = JSON.parse(execSync(cmd, { encoding: "utf-8" }));
  return out.mid_price;
}
```

### Tick Size Rounding

Polymarket uses variable tick sizes per market. Always round prices to the market's tick size
(fetched via `grimoire venue polymarket tick-size --token-id <id>`) before placing orders.

```typescript
function roundToTick(price: number, tickSize: number): number {
  return Math.round(price / tickSize) * tickSize;
}
```
