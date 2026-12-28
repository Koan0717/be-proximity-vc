# app（予定）

将来の **Flutter アプリ（Windows / iOS / Android）** の配置予定フォルダです。

- モード構成:
  - **ローカルモード（Windows のみ）**: 中継エンジンを同梱して `localhost` で自動起動（VPS 不要）
  - **リモートモード（Windows / iOS / Android）**: PC または VPS 上の中継エンジンへ HTTPS / WSS + 認証キーで接続
- セキュリティ: Bot トークンや認証キーは `flutter_secure_storage` で OS の安全な領域に保存予定。
- まずは `server-node/` で Step 0 検証を終えてから作成します。
