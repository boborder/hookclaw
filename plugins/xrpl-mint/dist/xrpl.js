import { Client, Wallet, AccountSetAsfFlags } from "xrpl";
const ENDPOINT = process.env.XRPL_ENDPOINT ?? "wss://s.altnet.rippletest.net:51233";
const ISSUER_SEED = process.env.ISSUER_SEED;
if (!ISSUER_SEED) {
    throw new Error("ISSUER_SEED env var is required");
}
const issuer = Wallet.fromSeed(ISSUER_SEED);
async function withClient(fn) {
    const client = new Client(ENDPOINT);
    await client.connect();
    try {
        return await fn(client);
    }
    finally {
        await client.disconnect();
    }
}
export function issuerAddress() {
    return issuer.classicAddress;
}
export async function setupIssuer() {
    return withClient(async (c) => {
        const tx = {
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
export async function mint(opts) {
    const recipient = Wallet.fromSeed(opts.recipientSeed);
    return withClient(async (c) => {
        const trust = {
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
        const pay = {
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
export async function balance(address) {
    return withClient(async (c) => {
        const r = await c.request({ command: "account_lines", account: address });
        return r.result.lines.map((l) => ({
            currency: l.currency,
            issuer: l.account,
            balance: l.balance,
        }));
    });
}
