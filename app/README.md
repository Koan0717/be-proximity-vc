# be-proximity-vc Flutter アプリ

Windows / iOS / Android 共通の操作アプリです。

## モード

- **ローカルモード（Windows のみ・VPS 不要）**: `server-node/` を裏で自動起動して `http://127.0.0.1:8787` へ接続します。
  - 「Bot設定」タブの「既存の `.env` から取り込む」ボタンで、そのまま移行できます。
- **リモートモード（Windows / iOS / Android）**: PC や VPS の `server-node` へ URL ＋ `API_AUTH_TOKEN` で接続します。

## 起動方法（Windows）

ルートフォルダの `Start-Windows-App.bat` をダブルクリックすると開きます（初回は `.env` を自動取り込み → 裏でサーバーを自動起動）。

開発時:
```powershell
cd app
flutter pub get
flutter run -d windows
```

※ 日本語パス（`ドキュメント` 等）上で `flutter build windows --release` を実行すると `gen_snapshot` が失敗することがあるため、その場合は一時的な英数字パスのジャンクション経由でビルドしてください。

## 秘密情報の保存

- **Windows**: OS 標準の **DPAPI (`CurrentUser`)** で暗号化して `%LOCALAPPDATA%\be-proximity-vc\secrets.dpapi` に保存します（平文・CLI 引数渡しなし）。
- **iOS / Android**: モバイル実機ビルド時に Keychain / Keystore プラグインを `SecretBackend` へ接続する予定です（現時点では平文保存せずメモリ保持のみ）。

## テスト

```powershell
cd app
flutter analyze
flutter test
```
