# core-rust（予定）

将来の **Rust 製音声中継・DSP コア** の配置予定フォルダです。

- 役割:
  - 12〜16 人超の多人数運用時の低レイテンシ・ゼロ GC 音声ミキシング
  - Flutter アプリ（Windows / Android）へのネイティブ組み込み（`flutter_rust_bridge`）
  - 想定クレート: `djs_voice` + `davey`（DAVE E2EE 音声送受信）
- まずは `server-node/` で Step 0（Discord DAVE 受信＋マイクラ `/wsserver`）を検証してから着手します。
