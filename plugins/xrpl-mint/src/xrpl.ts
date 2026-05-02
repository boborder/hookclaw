import { Client, Wallet, type Payment, type TrustSet, type AccountSet, AccountSetAsfFlags } from "xrpl";

const ENDPOINT = process.env.XRPL_ENDPOINT ?? "wss://s.altnet.rippletest.net:51233";
const ISSUER_SEED = process.env.ISSUER_SEED;

if (!ISSUER_SEED) {
  throw new Error("ISSUER_SEED env var is required");
}

const issuer = Wallet.fromSeed(ISSUER_SEED);

async function withClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client(ENDPOINT);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.disconnect();
  }
}

export function issuerAddress(): string {
  return issuer.classicAddress;
}

export async function setupIssuer(): Promise<{ hash: string; explorer: string }> {
  return withClient(async (c) => {
    const tx: AccountSet = {
      TransactionType: "AccountSet",
      Account: issuer.classicAddress,
      SetFlag: AccountSetAsfFlags.asfDefaultRipple,
    };
    const prepared = await c.autofill(tx);
    const signed = issuer.sign(prepared);
    const result = await c.submitAndWait(signed.tx_blob);
    return {
      hash: result.result.hash,
      explorer: `https://testnet.xrpl.org/transactions/${result.result.hash}`,
    };
  });
}

export async function mint(opts: {
  code: string;
  amount: string;
  recipientSeed: string;
}): Promise<{ trustHash: string; payHash: string; explorer: string }> {
  const recipient = Wallet.fromSeed(opts.recipientSeed);
  return withClient(async (c) => {
    const trust: TrustSet = {
      TransactionType: "TrustSet",
      Account: recipient.classicAddress,
      LimitAmount: {
        currency: opts.code,
        issuer: issuer.classicAddress,
        value: "1000000000",
      },
    };
    const tPrep = await c.autofill(trust);
    const tSigned = recipient.sign(tPrep);
    const tRes = await c.submitAndWait(tSigned.tx_blob);

    const pay: Payment = {
      TransactionType: "Payment",
      Account: issuer.classicAddress,
      Destination: recipient.classicAddress,
      Amount: {
        currency: opts.code,
        issuer: issuer.classicAddress,
        value: opts.amount,
      },
    };
    const pPrep = await c.autofill(pay);
    const pSigned = issuer.sign(pPrep);
    const pRes = await c.submitAndWait(pSigned.tx_blob);

    return {
      trustHash: tRes.result.hash,
      payHash: pRes.result.hash,
      explorer: `https://testnet.xrpl.org/accounts/${recipient.classicAddress}`,
    };
  });
}

export async function balance(address: string): Promise<
  Array<{ currency: string; issuer: string; balance: string }>
> {
  return withClient(async (c) => {
    const r = await c.request({ command: "account_lines", account: address });
    return r.result.lines.map((l) => ({
      currency: l.currency,
      issuer: l.account,
      balance: l.balance,
    }));
  });
}
