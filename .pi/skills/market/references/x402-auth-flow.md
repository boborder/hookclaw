---
title: X402 Payment Authentication Flow
impact: HIGH
tags: [x402, erc-402, payment, auth, web3]
---

# X402 Payment Authentication Flow

X402 is a lightweight protocol for HTTP-native on-chain payment authentication.
It maps HTTP `402 Payment Required` to ERC-402 payment proofs (EIP-712 typed data signatures).

## Why Use X402 for Polymarket

- **Verifiable access**: Strategy signals or market data can be gated behind micro-payments
- **No API keys**: On-chain proofs replace bearer-token auth
- **Programmable**: Smart contracts can verify proofs permissionlessly
- **Granular**: Pay per request, not per subscription

## Protocol Handshake

### 1. Initial Request (no payment)

```http
GET /signal/bitcoin-above-100k HTTP/1.1
Host: strategy.example
Accept: application/json
```

### 2. 402 Response with Payment Requirements

```http
HTTP/1.1 402 Payment Required
X402-Version: 1
X402-Network: 137
X402-Receiver: 0xAbC...123
X402-Amount: 1000000
X402-Deadline: 1715123456
X402-Nonce: 42
X402-Resource: signal/bitcoin-above-100k
X402-Scheme: exact

{
  "error": "PaymentRequired",
  "message": "X402 payment proof required"
}
```

Fields:
- `X402-Version`: protocol version (`1`)
- `X402-Network`: chain ID (`137` = Polygon, `1` = Ethereum)
- `X402-Receiver`: address receiving payment
- `X402-Amount`: smallest unit of token (USDC has 6 decimals, so `1000000` = 1 USDC)
- `X402-Deadline`: unix timestamp after which proof is invalid
- `X402-Nonce`: unique per-receiver nonce (replay protection)
- `X402-Resource`: scoped identifier for the resource being accessed
- `X402-Scheme`: pricing scheme (`exact`|`per-second`; use `exact` for discrete signals)

### 3. Client Signs Payment Proof

Construct EIP-712 typed data:

```typescript
const domain = {
  name: "X402Payment",
  version: "1",
  chainId: 137,
  verifyingContract: "0x...",  // optional escrow contract
};

const types = {
  PaymentProof: [
    { name: "receiver", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "resource", type: "string" },
  ],
};

const value = {
  receiver: "0xAbC...123",
  amount: 1000000n,
  deadline: 1715123456n,
  nonce: 42n,
  resource: "signal/bitcoin-above-100k",
};

const signature = await wallet.signTypedData(domain, types, value);
```

Encode proof for header:

```
X-Payment-Proof: 1:137:<hex_signature>
```

### 4. Authenticated Request

```http
GET /signal/bitcoin-above-100k HTTP/1.1
Host: strategy.example
Accept: application/json
X-Payment-Proof: 1:137:0x<signature_hex>
```

### 5. Server Verification

Server recovers signer from EIP-712 signature and validates:
1. Signature recovers to non-zero address
2. `deadline >= block.timestamp`
3. `nonce` not previously used for this receiver (replay check)
4. Optional: on-chain token transfer/allowance sufficient

On success, server returns the signal payload.

## X402 Client Snippet (viem)

```typescript
import { createWalletClient, http, parseGwei } from "viem";
import { polygon } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";

async function createPaymentProof(
  receiver: `0x${string}`,
  amount: bigint,
  deadline: bigint,
  nonce: bigint,
  resource: string,
  privateKey: `0x${string}`
): Promise<string> {
  const account = privateKeyToAccount(privateKey);
  const client = createWalletClient({ account, chain: polygon, transport: http() });

  const domain = {
    name: "X402Payment",
    version: "1",
    chainId: polygon.id,
  };

  const types = {
    PaymentProof: [
      { name: "receiver", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "resource", type: "string" },
    ],
  };

  const signature = await client.signTypedData({
    domain,
    types,
    primaryType: "PaymentProof",
    message: { receiver, amount, deadline, nonce, resource },
  });

  return `1:${polygon.id}:${signature}`;
}
```

## Polymarket Strategy Gating Patterns

| Pattern | X402 Resource | Amount | Typical TTL |
|---------|--------------|--------|-------------|
| Per-signal | `signal/{market_slug}` | 0.01-0.05 USDC | 60s |
| Stream access | `stream/{market_slug}` | 0.10 USDC/hr | 3600s |
| Strategy execution | `execute/{strategy_id}` | 0.50-2.00 USDC | 300s |

For time-based streaming, use `per-second` scheme:
- Client pays upfront for a time window
- Server tracks consumed seconds via `X402-Consumed-Seconds` header in streaming responses

## Security Considerations

- Always validate `deadline` against current block time
- Store `(receiver, nonce)` pairs in a nonce tracking store (Redis/DB) to prevent replays
- On `per-second` schemes, cap maximum预付 amount and refund unused on disconnect
- Verify `resource` matches the requested endpoint path to prevent proof laundering
