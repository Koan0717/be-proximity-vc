# be-proximity-vc

Minecraft 統合版（通常ホストワールド）と **Discord だけ** で完結する、リアルな距離減衰・水中こもり音・ミュート対応ボイスチャットです。

## 目指す構成

- **通常ホストワールド対応**: 外部の WebSocket サーバーへ `/wsserver` で接続（Behavior Pack なしでも動作可能）
- **Discord 完結**: 1 人 1 つの個別 VC ＋ 人数分の Bot による音声中継・加工（参加者はロビー VC に入るだけで自動移動し、Discord のミュートがそのまま使える）
- **音の加工**: 距離減衰・左右の立体感（パン）・頭が水に入ったときのこもり音（ローパスフィルタ）
- **将来のマルチデバイス対応**:
  - Windows 版 Flutter アプリ: ローカルモード（VPS なし・内蔵エンジン）／リモートモード
  - iOS / Android 版 Flutter アプリ: リモートモード（PC / VPS の中継サーバーへ接続して操作）
  - Android 内蔵や多人数軽量化を見据えた Rust コア（`core-rust/`）

詳しい設計は [docs/architecture.md](docs/architecture.md) を参照してください。

## フォルダ構成

| フォルダ | 中身 |
| :--- | :--- |
| `server-node/` | Node.js + TypeScript の中継サーバー＆ **Step 0 検証ツール** |
| `core-rust/` | 将来の Rust 製音声/中継コア（プレースホルダ） |
| `app/` | 将来の Flutter UI アプリ（プレースホルダ） |
| `docs/` | 全体設計・プロトコル・音声処理の仕様メモ |

## Step 0 クイックスタート（まずはここから動作確認）

```powershell
cd server-node
npm install
Copy-Item .env.example .env
```

### 1. マイクラ統合版 `/wsserver` 疎通テスト

1. ワールド設定で **チート ON** にし、ゲーム設定の **「暗号化された WebSocket を要求する」を OFF** にします（ローカル `ws://` 用）。
2. 次を実行します:
   ```powershell
   npm run verify:bedrock
   ```
3. マイクラのチャット欄で表示されたコマンド（例: `/wsserver localhost:19131`）を実行します。
4. 座標・向き・次元・頭の水没状態がターミナルに表示されれば成功です。
   - ターミナルに `mute <プレイヤー名>` と入力すると、その人の画面下部（actionbar）に `🔇 MUTED` を送れます。
   - 終了は `quit`。

> **Switch ホストを使う場合**: Switch 単体では `localhost` が使えないため、PC / VPS の IP（または TLS 付き `wss://`）で疎通できるか実機で確認してください。

### 2. Discord DAVE 音声エコー＆水中こもり音テスト

1. `.env` にテスト用 Bot の `DISCORD_TOKEN`、`DISCORD_GUILD_ID`、`DISCORD_VOICE_CHANNEL_ID` を記入します（`.env` は `.gitignore` 済み）。
2. 次を実行します:
   ```powershell
   npm run verify:echo
   ```
3. 指定したボイスチャンネルに入って話すと、約 0.5 秒遅れで自分の声が返ってきます。
4. ターミナルからリアルタイムで試せます:
   - `uw` … 水中こもり音の ON / OFF
   - `dist 12` … 擬似的な距離（メートル）を変更して音量減衰を確認
   - `pan 0.7` / `pan -0.7` / `pan 0` … 左右バランスを確認
   - Discord でマイクをミュートすると、状態変化がログに表示されます
   - `status` … 現在の設定表示 / `quit` … 終了

## テスト

```powershell
cd server-node
npm run typecheck
npm test
```
