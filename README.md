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

## 本体サーバー (MVP) の起動

Step 0 が通ったら、複数 Bot・ロビー VC 自動移動・マイクラ実座標・水中フィルタ・ミュート表示・管理 API をまとめた本体サーバーを動かせます。

1. `server-node/.env` に設定を記入します（`.env.example` 参照）。
   - **2 人で遊ぶ場合**: `COORDINATOR_AS_RELAY=true`（デフォルト）なら、**司令 Bot（`DISCORD_COORDINATOR_TOKEN`）＋追加 Bot 1 体（`DISCORD_RELAY_TOKENS`）の合計 2 体**だけで動きます。
   - **1 人テスト**: `DISCORD_RELAY_TOKENS` を空のまま起動し、ターミナルで `echo on` と打つと自分の声で距離減衰・水中こもりを試せます。
   - Bot に必要な権限: `チャンネルの管理`、`チャンネルを見る`、`メッセージを送信`、`埋め込みリンク`、`メッセージ履歴を読む`、`接続`、`発言`、`メンバーを移動`（アプリの「招待」ボタンで自動付与）。
2. 起動します:
   ```powershell
   cd server-node
   npm start
   ```
3. マイクラ側から `/wsserver localhost:19131` で接続し、**振り分け VC** に入ると **マイクラ ID 名の個別 VC** が自動作成されて移動します（未連携なら `未連携-名前` で作成 → 紐づけ完了時に自動リネーム）。
   - 個別 VC とマイクラの両方から **10 秒以上** いなくなると、個別 VC は自動で削除されます。
   - 振り分け VC や未連携／マイクラ未接続の個別 VC のテキストチャットには、**「本人紐づけ」** / **「代理紐づけ（管理者）」** ボタン付きの案内パネルが自動表示されます（`/vc-panel` で再設置も可能）。
4. 管理 API（Flutter アプリ接続用）:
   - `GET http://127.0.0.1:8787/api/health` / `GET /api/status`
   - `PATCH /api/config` / `PUT /api/links/:discordUserId` / `WS /api/events`
   - `API_HOST` をローカル以外に変更する場合は `API_AUTH_TOKEN` の設定が必須です。

## Flutter アプリ（Windows / iOS / Android）

- **Windows（開くだけ・1 クリック起動）**: ルートフォルダの `Start-Windows-App.bat` をダブルクリックすると、Release 版アプリが起動し、初回は既存の `server-node/.env` を自動取り込み → 裏でサーバーまで自動起動します。
- **開発起動**:
  ```powershell
  cd app
  flutter pub get
  flutter run -d windows
  ```
- **主な機能**:
  - **1 人テスト（防具立てデバッグ）**: ホーム画面の「防具立てを召喚してテスト開始」で現在地に `VC_TEST` 防具立て（タグ `be_pvc_dummy`）を出し、自分の声を防具立ての位置から少し遅れて再生。距離・左右/前後・水中・洞窟を 1 人で体験できます。
  - **洞窟エコー（リバーブ）**: 天井＋壁に囲まれた場所や地下深部を自動検出し、洞窟の反響をかけます（「音声設定」で強さ調整・強制 ON テストも可能）。
  - **立体方向感（パン）**: 自分の向きと相手の位置から左右の聞こえ方・真後ろの頭影 attenuation を自動調整します。

※ iOS / Android では「リモート (PC / VPS)」モードで接続します。

## テスト

```powershell
cd server-node
npm run typecheck
npm run build
npm test
```
