import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { setupIssuer, mint, balance, issuerAddress } from "./xrpl.js";
const server = new McpServer({
    name: "xrpl-mint",
    version: "0.1.0",
});
server.tool("xrpl_setup_issuer", "Enable DefaultRipple on the configured issuer wallet (one-time setup before minting).", {}, async () => {
    const r = await setupIssuer();
    return {
        content: [
            {
                type: "text",
                text: `Issuer ${issuerAddress()} now has DefaultRipple enabled.\nTx: ${r.explorer}`,
            },
        ],
    };
});
server.tool("xrpl_mint", "Issue an IOU token on XRPL Testnet to a recipient. Auto-creates the recipient's TrustLine, then sends the Payment from the issuer.", {
    code: z
        .string()
        .min(3)
        .describe("3-letter currency code or 40-char hex (e.g. 'TST', 'LOBSTER')"),
    amount: z.string().describe("Amount as decimal string, e.g. '500'"),
    recipientSeed: z
        .string()
        .describe("Seed (sXXX...) of the recipient wallet on Testnet"),
}, async ({ code, amount, recipientSeed }) => {
    const currency = code.length <= 3
        ? code.toUpperCase()
        : Buffer.from(code.toUpperCase().padEnd(20, "\0"))
            .toString("hex")
            .toUpperCase();
    const r = await mint({ code: currency, amount, recipientSeed });
    return {
        content: [
            {
                type: "text",
                text: `Minted ${amount} ${code} from issuer ${issuerAddress()}.\n` +
                    `TrustSet tx: https://testnet.xrpl.org/transactions/${r.trustHash}\n` +
                    `Payment tx: https://testnet.xrpl.org/transactions/${r.payHash}\n` +
                    `Recipient account: ${r.explorer}`,
            },
        ],
    };
});
server.tool("xrpl_balance", "List trust-line balances (issued tokens) for an XRPL address.", {
    address: z.string().describe("Classic XRPL address (rXXX...)"),
}, async ({ address }) => {
    const lines = await balance(address);
    if (lines.length === 0) {
        return { content: [{ type: "text", text: `${address}: no trust lines.` }] };
    }
    const body = lines
        .map((l) => `  ${l.balance} ${l.currency} (issuer ${l.issuer})`)
        .join("\n");
    return {
        content: [
            { type: "text", text: `Trust-line balances for ${address}:\n${body}` },
        ],
    };
});
const transport = new StdioServerTransport();
await server.connect(transport);
