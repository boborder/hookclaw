# clawcrown

> OpenClaw のチャットから自然言語で **XRPL Testnet にトークンを発行・配布** できる MCP プラグイン。
> akindo [Wave-Hack (XRPL)](https://app.akindo.io/wave-hacks/eaKEp9dxBH8JwEErg) 1 時間 MVP。

```
👤 LOBSTER を 500 枚 sEdRECIPIENT... に発行して
🤖 ✅ Minted. TrustSet + Payment 完了
   https://testnet.xrpl.org/accounts/rYYY...
```

## 何が新しいか

- OpenClaw (チャット UX × LLM ツール呼び出し) と XRPL (3 秒決済・ネイティブ IOU) を素直に繋いだ例が Wave-Hack に未提出
- ウォレットアプリも SDK も不要。チャット 1 行で `TrustSet → Payment` まで自動

## アーキテクチャ

```
Web UI ─┐
        ├─▶ OpenClaw Gateway ──stdio MCP──▶ xrpl-mint ──▶ xrpl.js ──▶ XRPL Testnet
Telegram┘                                                wss://s.altnet.rippletest.net:51233
```

## MCP ツール

| ツール | 役割 |
|---|---|
| `xrpl_setup_issuer` | issuer の `DefaultRipple` を有効化 (初回 1 回) |
| `xrpl_mint` | 受信者の TrustLine 設定 → issuer から Payment |
| `xrpl_balance` | `account_lines` で trust-line 残高を一覧 |

## セットアップ

### 1. Testnet ウォレット取得
[XRPL faucet](https://faucet.altnet.rippletest.net/accounts) で issuer 用ウォレットを 1 つ作り、表示される **Secret (sEd...)** を控える。1000 XRP が自動付与される。

### 2. 環境変数
```bash
cp .env.example .env
# .env を編集
#   ANTHROPIC_API_KEY=sk-ant-...
#   ISSUER_SEED=sEd...
```

### 3. プラグインをビルド
```bash
cd plugins/xrpl-mint && npm install && npm run build && cd ../..
```

### 4. OpenClaw を起動
```bash
docker compose up -d
docker compose exec openclaw-cli openclaw onboard
# プロンプト:
#   Continue → Yes
#   LLM provider → Anthropic
```

> **メモ**: gateway が `mode=remote` で起動拒否する場合は、compose.yaml の gateway コマンド末尾に `--allow-unconfigured` を付けるか、`openclaw config set gateway.mode local` を実行する。

### 5. MCP サーバを登録
```bash
docker compose exec openclaw-cli openclaw mcp set xrpl-mint "$(jq -nc \
  --arg seed "$(grep ^ISSUER_SEED .env | cut -d= -f2)" \
  '{command:"node", args:["/plugins/xrpl-mint/dist/server.js"], env:{ISSUER_SEED:$seed, XRPL_ENDPOINT:"wss://s.altnet.rippletest.net:51233"}}')"
```

### 6. アクセス
http://127.0.0.1:18789

## デモ会話

```
👤 まず issuer のセットアップして
🤖 Issuer rXXX... に DefaultRipple を有効化
   https://testnet.xrpl.org/transactions/<hash>

👤 受信用ウォレット seed: sEdRECIPIENT...
   LOBSTER を 500 枚 発行して
🤖 Minted 500 LOBSTER from rXXX...
   TrustSet: https://testnet.xrpl.org/transactions/<hash>
   Payment:  https://testnet.xrpl.org/transactions/<hash>
   Recipient: https://testnet.xrpl.org/accounts/rYYY...

👤 rYYY... の残高は?
🤖 500 LOBSTER (issuer rXXX...)
```

## 検証 (end-to-end)

1. http://127.0.0.1:18789 でチャット送信
2. [testnet.xrpl.org](https://testnet.xrpl.org) で issuer/recipient のトランザクション確認
3. recipient の `Trust Lines` タブにトークンが表示される

## 制約 (1 時間スコープ)

- Testnet のみ (Mainnet 非対応)
- recipient の seed をツール引数で受ける割り切り
- カスタム IOU のみ。RLUSD 非対応

## ロードマップ

- [ ] Xaman 署名委任で recipient seed 不要化
- [ ] RLUSD Mainnet + DEX/AMM 連携
- [ ] OpenClaw の Telegram / Discord / iMessage チャネル展開

## ライセンス
MIT
