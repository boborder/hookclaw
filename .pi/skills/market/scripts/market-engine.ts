#!/usr/bin/env bun
/**
 * market-engine.ts
 *
 * Boilerplate polling engine for Polymarket automated strategies.
 * Supports threshold-based execution, X402 payment gating, and risk guards.
 *
 * Usage:
 *   bun run scripts/market-engine.ts --strategy=threshold
 *
 * Required env (or .env file):
 *   POLYMARKET_PRIVATE_KEY    - wallet private key (or use grimoire cast injection)
 *   POLY_THRESHOLD_TOKEN_ID   - target CLOB token id
 *   POLY_THRESHOLD_BUY_BELOW  - price to buy below
 *   POLY_THRESHOLD_SELL_ABOVE - price to sell above
 *   POLY_THRESHOLD_SIZE       - order size
 *
 * Optional:
 *   POLY_TICK_SEC             - poll interval (default: 15)
 *   POLY_X402_SIGNAL_URL      - X402-gated signal endpoint
 *   POLY_X402_RECEIVER        - X402 payment receiver address
 */

import { parseArgs } from "util";
import { execSync } from "child_process";

// ── CLI args ───────────────────────────────────────────────────────────
const { values } = parseArgs({
  args: Bun.argv,
  options: {
    strategy: { type: "string", default: "threshold" },
    dryRun:   { type: "boolean", default: false },
  },
  strict: true,
  allowPositionals: true,
});

const STRATEGY = values.strategy as "threshold" | "spread" | "rebalance";
const DRY_RUN = values.dryRun ?? false;

// ── Config from env ────────────────────────────────────────────────────
const TICK_SEC = Number(process.env.POLY_TICK_SEC || 15);
const TOKEN_ID = process.env.POLY_THRESHOLD_TOKEN_ID!;
const BUY_BELOW = Number(process.env.POLY_THRESHOLD_BUY_BELOW);
const SELL_ABOVE = Number(process.env.POLY_THRESHOLD_SELL_ABOVE);
const SIZE = Number(process.env.POLY_THRESHOLD_SIZE);
const ORDER_TYPE = (process.env.POLY_THRESHOLD_ORDER_TYPE || "GTC") as "GTC" | "GTD" | "FOK" | "FAK";
const MODE = (process.env.POLY_THRESHOLD_MODE || "oneshot") as "oneshot" | "cycle";

// Risk guards
const MAX_POSITION_USD = Number(process.env.POLY_RISK_MAX_POSITION_USD || 1000);
const MAX_ORDER_SIZE = Number(process.env.POLY_RISK_MAX_ORDER_SIZE || 500);
const DAILY_CUTOFF = Number(process.env.POLY_RISK_DAILY_CUTOFF || 200);
const ALLOWLIST = (process.env.POLY_RISK_ALLOWLIST || "").split(",").map(s => s.trim()).filter(Boolean);
const ORDER_COOLDOWN_MS = Number(process.env.POLY_RISK_ORDER_COOLDOWN_MS || 5000);

// X402
const X402_SIGNAL_URL = process.env.POLY_X402_SIGNAL_URL;
const X402_RECEIVER = process.env.POLY_X402_RECEIVER;

// ── State ──────────────────────────────────────────────────────────────
let running = true;
let lastOrderAt: Record<string, number> = {};
let sideFlip: Record<string, "BUY" | "SELL"> = {};

// ── Helpers ────────────────────────────────────────────────────────────
function grimoire(args: string[]): any {
  const cmd = ["grimoire", "venue", "polymarket", ...args, "--format", "json"].join(" ");
  if (DRY_RUN) {
    console.log(`[DRY] ${cmd}`);
    return {};
  }
  return JSON.parse(execSync(cmd, { encoding: "utf-8", timeout: 30000 }));
}

async function getMidPrice(tokenId: string): Promise<number | null> {
  try {
    const out = grimoire(["midpoint", "--token-id", tokenId]);
    return out.mid_price ?? null;
  } catch {
    return null;
  }
}

async function getOpenOrders(tokenId: string): Promise<any[]> {
  try {
    const out = grimoire(["open-orders", "--market", tokenId]);
    return out.orders ?? [];
  } catch {
    return [];
  }
}

async function getPositions(address: string): Promise<any[]> {
  try {
    const out = grimoire(["data", "positions", address]);
    return out.positions ?? [];
  } catch {
    return [];
  }
}

function checkAllowlist(conditionId: string) {
  if (ALLOWLIST.length > 0 && !ALLOWLIST.includes(conditionId)) {
    throw new Error(`Market ${conditionId} not in allowlist`);
  }
}

function checkOrderSize(size: number, price: number) {
  if (size * price > MAX_ORDER_SIZE) {
    throw new Error(`Order size ${size * price} > ${MAX_ORDER_SIZE}`);
  }
}

function checkCooldown(tokenId: string) {
  const last = lastOrderAt[tokenId] || 0;
  if (Date.now() - last < ORDER_COOLDOWN_MS) {
    throw new Error(`Cooldown active for ${tokenId}`);
  }
}

async function hasRestingOrder(tokenId: string, side: string, price: number, tol = 0.01) {
  const orders = await getOpenOrders(tokenId);
  return orders.some((o: any) => o.side === side && Math.abs(o.price - price) <= tol);
}

async function checkPositionLimit(tokenId: string, side: "BUY" | "SELL", size: number, price: number) {
  // Placeholder: derive address from POLYMARKET_PRIVATE_KEY or env
  const address = process.env.POLY_ADDRESS || "0x0";
  const positions = await getPositions(address);
  const current = positions.find((p: any) => p.token_id === tokenId)?.value || 0;
  const projected = side === "BUY" ? current + size * price : current;
  if (projected > MAX_POSITION_USD) {
    throw new Error(`Position limit ${projected} > ${MAX_POSITION_USD}`);
  }
}

// ── X402 Signal Fetch ──────────────────────────────────────────────────
async function fetchX402Signal(resource: string): Promise<any> {
  if (!X402_SIGNAL_URL || !X402_RECEIVER) {
    throw new Error("X402_SIGNAL_URL and X402_RECEIVER required for X402 flows");
  }
  const url = `${X402_SIGNAL_URL}/${resource}`;

  // 1. Probe for 402
  const probe = await fetch(url, { headers: { Accept: "application/json" } });
  if (probe.status !== 402) {
    // Not gated or already accessible
    return probe.json();
  }

  const version = probe.headers.get("X402-Version") || "1";
  const network = probe.headers.get("X402-Network") || "137";
  const receiver = probe.headers.get("X402-Receiver") || X402_RECEIVER;
  const amount = probe.headers.get("X402-Amount") || "1000000";
  const deadline = probe.headers.get("X402-Deadline") || String(Math.floor(Date.now() / 1000) + 300);
  const nonce = probe.headers.get("X402-Nonce") || String(Math.floor(Math.random() * 1e9));

  // 2. Sign proof (placeholder — replace with viem signTypedData)
  // const proof = await signX402Proof({ receiver, amount, deadline, nonce, resource });
  const proof = "PLACEHOLDER_PROOF";

  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-Payment-Proof": `${version}:${network}:${proof}`,
  };

  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error(`X402 fetch failed: ${resp.status}`);
  return resp.json();
}

// ── Strategies ─────────────────────────────────────────────────────────
async function thresholdStrategy() {
  if (!TOKEN_ID || isNaN(BUY_BELOW) || isNaN(SELL_ABOVE) || !SIZE) {
    throw new Error("threshold strategy requires TOKEN_ID, BUY_BELOW, SELL_ABOVE, SIZE");
  }

  const mid = await getMidPrice(TOKEN_ID);
  if (mid === null) {
    console.log(`[tick] no mid for ${TOKEN_ID}`);
    return;
  }
  console.log(`[tick] mid=${mid} buy<${BUY_BELOW} sell>${SELL_ABOVE}`);

  const activeSide = sideFlip[TOKEN_ID];

  // BUY leg
  if ((!activeSide || activeSide === "BUY") && mid < BUY_BELOW) {
    if (await hasRestingOrder(TOKEN_ID, "BUY", BUY_BELOW)) {
      console.log("[skip] resting BUY order exists");
      return;
    }
    try {
      checkAllowlist(TOKEN_ID);
      checkCooldown(TOKEN_ID);
      checkOrderSize(SIZE, BUY_BELOW);
      await checkPositionLimit(TOKEN_ID, "BUY", SIZE, BUY_BELOW);
    } catch (e: any) {
      console.log(`[guard] ${e.message}`);
      return;
    }

    grimoire(["custom", `op=order`, `token_id=${TOKEN_ID}`, `price=${BUY_BELOW}`, `size=${SIZE}`, `side=BUY`, `order_type=${ORDER_TYPE}`]);
    lastOrderAt[TOKEN_ID] = Date.now();
    if (MODE === "cycle") sideFlip[TOKEN_ID] = "SELL";
    console.log(`[exec] BUY ${SIZE} @ ${BUY_BELOW}`);
    return;
  }

  // SELL leg
  if ((!activeSide || activeSide === "SELL") && mid > SELL_ABOVE) {
    if (await hasRestingOrder(TOKEN_ID, "SELL", SELL_ABOVE)) {
      console.log("[skip] resting SELL order exists");
      return;
    }
    try {
      checkAllowlist(TOKEN_ID);
      checkCooldown(TOKEN_ID);
      checkOrderSize(SIZE, SELL_ABOVE);
      await checkPositionLimit(TOKEN_ID, "SELL", SIZE, SELL_ABOVE);
    } catch (e: any) {
      console.log(`[guard] ${e.message}`);
      return;
    }

    grimoire(["custom", `op=order`, `token_id=${TOKEN_ID}`, `price=${SELL_ABOVE}`, `size=${SIZE}`, `side=SELL`, `order_type=${ORDER_TYPE}`]);
    lastOrderAt[TOKEN_ID] = Date.now();
    if (MODE === "cycle") sideFlip[TOKEN_ID] = "BUY";
    console.log(`[exec] SELL ${SIZE} @ ${SELL_ABOVE}`);
    return;
  }
}

async function spreadStrategy() {
  console.log("[strategy] spread capture not yet implemented");
}

async function rebalanceStrategy() {
  console.log("[strategy] rebalance not yet implemented");
}

// ── Main Loop ──────────────────────────────────────────────────────────
function isEmergencyStopped(): boolean {
  try {
    return require("fs").existsSync("/tmp/poly-stop");
  } catch { return false; }
}

async function tick() {
  if (isEmergencyStopped()) {
    console.log("[stop] emergency sentinel /tmp/poly-stop detected");
    running = false;
    return;
  }

  try {
    switch (STRATEGY) {
      case "threshold":
        await thresholdStrategy();
        break;
      case "spread":
        await spreadStrategy();
        break;
      case "rebalance":
        await rebalanceStrategy();
        break;
      default:
        console.error(`[error] unknown strategy ${STRATEGY}`);
        running = false;
    }
  } catch (e: any) {
    console.error(`[error] ${e.message}`);
  }
}

console.log(`[engine] strategy=${STRATEGY} tick=${TICK_SEC}s dryRun=${DRY_RUN}`);
const interval = setInterval(tick, TICK_SEC * 1000);
tick();

process.on("SIGINT", () => {
  console.log("[engine] shutting down");
  clearInterval(interval);
  running = false;
  process.exit(0);
});
