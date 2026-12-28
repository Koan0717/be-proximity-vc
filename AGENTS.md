# be-proximity-vc の決まり（AI エージェント向け）

Minecraft 統合版（通常ホストワールド）と Discord だけで完結する、距離減衰・水中こもり音・ミュート対応ボイスチャットのプロジェクト。
将来的には **Flutter アプリ（Windows ローカルモード＋Windows/iOS/Android リモートモード）** と **Rust コア（Android/Windows 内蔵・軽量化）** を同じリポジトリで育てる。

## フォルダ構成

- `server-node/` … Node.js 24 + TypeScript。まずはここから **Step 0 検証ツール（Discord DAVE 音声エコー・マイクラ `/wsserver`）** と中継サーバーを動かす。
- `core-rust/` … 将来の Rust 製音声/中継コア置き場（Android/Windows 内蔵・多人数向け軽量化）。
- `app/` … 将来の Flutter アプリ置き場（ローカルモード／リモートモード切替 UI）。
- `docs/` … 設計メモ（`docs/architecture.md`）。

## 確かめ方

- 型チェック: `cd server-node && npm run typecheck`
- ユニットテスト: `cd server-node && npm test`
- マイクラ `/wsserver` 検証: `cd server-node && npm run verify:bedrock`
- Discord DAVE 音声エコー検証: `cd server-node && npm run verify:echo`

## 進め方・安全面

- このリポジトリは **Public（公開）**。`.env`・Discord Bot トークン・認証キーは絶対に git に入れない・ログに出さない。
- push・PR 作成・マージの前には必ずユーザーに確認する。
- Discord の **複数 Bot で REST API のレート制限を回避しない**。VC 移動や権限編集などの REST 処理は司令 Bot 1 体に集約する。
- DAVE E2EE（2026 年必須化）対応のため、Node.js では `@discordjs/voice` + `@snazzah/davey` + `sodium-native` + ネイティブ版 `@discordjs/opus` を使う。
- 接続時は `selfDeaf: false`、`group: botId`（1 プロセス複数 Client の衝突防止）を必須にする。
- マイクラの水中（頭水没）判定は `~ ~1.62 ~` ではなく、必ず **`tag @a remove uw` のあとに `anchored eyes if block ^ ^ ^ water`** を使う（泳ぎ・スニーク時のズレ防止）。

## 返事

- ユーザーへの返事・報告はすべて日本語で書く。
