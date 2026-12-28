import 'dart:convert';
import 'dart:io';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/bridge_models.dart';

class AppSettings {
  const AppSettings({
    this.mode = AppMode.local,
    this.autoStartLocal = true,
    this.remoteBaseUrl = 'https://your-vps.example.com',
    this.remoteAuthToken = '',
    this.serverNodePath = '',
    this.guildId = '',
    this.lobbyVcId = '',
    this.privateCategoryId = '',
    this.bots = const [],
  });

  final AppMode mode;
  final bool autoStartLocal;
  final String remoteBaseUrl;
  final String remoteAuthToken;
  final String serverNodePath;
  final String guildId;
  final String lobbyVcId;
  final String privateCategoryId;
  final List<BotEntry> bots;

  AppSettings copyWith({
    AppMode? mode,
    bool? autoStartLocal,
    String? remoteBaseUrl,
    String? remoteAuthToken,
    String? serverNodePath,
    String? guildId,
    String? lobbyVcId,
    String? privateCategoryId,
    List<BotEntry>? bots,
  }) {
    return AppSettings(
      mode: mode ?? this.mode,
      autoStartLocal: autoStartLocal ?? this.autoStartLocal,
      remoteBaseUrl: remoteBaseUrl ?? this.remoteBaseUrl,
      remoteAuthToken: remoteAuthToken ?? this.remoteAuthToken,
      serverNodePath: serverNodePath ?? this.serverNodePath,
      guildId: guildId ?? this.guildId,
      lobbyVcId: lobbyVcId ?? this.lobbyVcId,
      privateCategoryId: privateCategoryId ?? this.privateCategoryId,
      bots: bots ?? this.bots,
    );
  }
}

abstract class SecretBackend {
  Future<String?> readSecretsJson();
  Future<void> writeSecretsJson(String json);
}

/// テストやモバイルビルド前のフォールバック（平文保存はしない）
class MemorySecretBackend implements SecretBackend {
  String? _value;

  @override
  Future<String?> readSecretsJson() async => _value;

  @override
  Future<void> writeSecretsJson(String json) async {
    _value = json;
  }
}

/// Windows DPAPI (CurrentUser) による暗号化保存。
/// 平文や暗号文はコマンドライン引数ではなく必ず stdin/stdout 経由で受け渡す。
class WindowsDpapiSecretBackend implements SecretBackend {
  WindowsDpapiSecretBackend({File? targetFile}) : _file = targetFile ?? _defaultFile();

  final File _file;

  static File _defaultFile() {
    final localAppData = Platform.environment['LOCALAPPDATA'] ?? Directory.current.path;
    return File('$localAppData\\be-proximity-vc\\secrets.dpapi');
  }

  File get file => _file;

  @override
  Future<String?> readSecretsJson() async {
    if (!_file.existsSync()) return null;
    final b64 = (await _file.readAsString()).trim();
    if (b64.isEmpty) return null;

    const script = r'''
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$cipherB64 = [Console]::In.ReadToEnd().Trim()
$cipher = [Convert]::FromBase64String($cipherB64)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $cipher, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
)
[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($plain))
''';

    final proc = await Process.start(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      runInShell: false,
    );
    proc.stdin.write(b64);
    await proc.stdin.close();

    final stdoutStr = await proc.stdout.transform(utf8.decoder).join();
    await proc.stderr.drain<void>();
    final code = await proc.exitCode;
    if (code != 0) return null;
    return stdoutStr;
  }

  @override
  Future<void> writeSecretsJson(String json) async {
    const script = r'''
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$text = [Console]::In.ReadToEnd()
$bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
$cipher = [System.Security.Cryptography.ProtectedData]::Protect(
  $bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser
)
[Console]::Out.Write([Convert]::ToBase64String($cipher))
''';

    final proc = await Process.start(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      runInShell: false,
    );
    proc.stdin.write(json);
    await proc.stdin.close();

    final stdoutStr = (await proc.stdout.transform(utf8.decoder).join()).trim();
    final stderrStr = await proc.stderr.transform(utf8.decoder).join();
    final code = await proc.exitCode;
    if (code != 0 || stdoutStr.isEmpty) {
      throw Exception('DPAPI 暗号化に失敗しました: $stderrStr');
    }

    await _file.parent.create(recursive: true);
    await _file.writeAsString(stdoutStr, flush: true);
  }
}

class SecretStore {
  SecretStore({SecretBackend? backend})
      : _backend = backend ??
            (Platform.isWindows
                ? WindowsDpapiSecretBackend()
                : MemorySecretBackend());

  static const _kMode = 'app_mode';
  static const _kAutoStartLocal = 'auto_start_local';
  static const _kRemoteUrl = 'remote_base_url';
  static const _kServerPath = 'server_node_path';
  static const _kGuildId = 'guild_id';
  static const _kLobbyVcId = 'lobby_vc_id';
  static const _kPrivateCategoryId = 'private_category_id';

  final SecretBackend _backend;

  Future<AppSettings> load() async {
    final prefs = await SharedPreferences.getInstance();
    final modeStr = prefs.getString(_kMode);
    final defaultMode = Platform.isWindows ? AppMode.local : AppMode.remote;
    final mode = modeStr == 'remote'
        ? AppMode.remote
        : (modeStr == 'local' && Platform.isWindows ? AppMode.local : defaultMode);

    String remoteAuthToken = '';
    List<BotEntry> bots = const [];
    try {
      final raw = await _backend.readSecretsJson();
      if (raw != null && raw.trim().isNotEmpty) {
        final decoded = jsonDecode(raw) as Map<String, dynamic>;
        remoteAuthToken = decoded['remoteAuthToken']?.toString() ?? '';
        final botsRaw = decoded['bots'] as List<dynamic>? ?? const [];
        bots = botsRaw
            .whereType<Map<String, dynamic>>()
            .map(BotEntry.fromJson)
            .where((b) => b.token.isNotEmpty)
            .toList();
      }
    } catch (_) {
      // 復号失敗時は空で継続
    }

    return AppSettings(
      mode: mode,
      autoStartLocal: prefs.getBool(_kAutoStartLocal) ?? true,
      remoteBaseUrl: prefs.getString(_kRemoteUrl) ?? 'https://your-vps.example.com',
      remoteAuthToken: remoteAuthToken,
      serverNodePath: prefs.getString(_kServerPath) ?? '',
      guildId: prefs.getString(_kGuildId) ?? '',
      lobbyVcId: prefs.getString(_kLobbyVcId) ?? '',
      privateCategoryId: prefs.getString(_kPrivateCategoryId) ?? '',
      bots: bots,
    );
  }

  Future<void> save(AppSettings settings) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kMode, settings.mode == AppMode.local ? 'local' : 'remote');
    await prefs.setBool(_kAutoStartLocal, settings.autoStartLocal);
    await prefs.setString(_kRemoteUrl, settings.remoteBaseUrl.trim());
    await prefs.setString(_kServerPath, settings.serverNodePath.trim());
    await prefs.setString(_kGuildId, settings.guildId.trim());
    await prefs.setString(_kLobbyVcId, settings.lobbyVcId.trim());
    await prefs.setString(_kPrivateCategoryId, settings.privateCategoryId.trim());

    final payload = jsonEncode({
      'remoteAuthToken': settings.remoteAuthToken.trim(),
      'bots': settings.bots.map((b) => b.toJson()).toList(),
    });
    await _backend.writeSecretsJson(payload);
  }

  static String? detectServerNodeDir([String preferred = '']) {
    if (!Platform.isWindows) return null;
    final candidates = <String>[
      if (preferred.trim().isNotEmpty) preferred.trim(),
      '${Directory.current.path}\\..\\server-node',
      '${Directory.current.path}\\server-node',
      r'C:\Users\kakij\OneDrive\ドキュメント\GitHub\be-proximity-vc\server-node',
    ];

    // Release exe の場所から親フォルダを遡って server-node を自動検出
    var dir = File(Platform.resolvedExecutable).parent;
    for (var i = 0; i < 8; i++) {
      candidates.add('${dir.path}\\server-node');
      final parent = dir.parent;
      if (parent.path == dir.path) break;
      dir = parent;
    }

    for (final path in candidates) {
      final pkg = File('$path\\package.json');
      if (pkg.existsSync()) {
        return Directory(path).absolute.path;
      }
    }
    return null;
  }

  /// ローカルの既存 server-node/.env から設定値を読み込む（ユーザーが明示操作した時だけ実行）
  static Future<Map<String, String>> readDotEnvFile(String serverNodeDir) async {
    final file = File('$serverNodeDir\\.env');
    if (!file.existsSync()) {
      throw Exception('.env ファイルが見つかりません: ${file.path}');
    }
    final lines = await file.readAsLines();
    final map = <String, String>{};
    for (final raw in lines) {
      final line = raw.trim();
      if (line.isEmpty || line.startsWith('#')) continue;
      final eq = line.indexOf('=');
      if (eq <= 0) continue;
      final key = line.substring(0, eq).trim();
      var value = line.substring(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        if (value.length >= 2) {
          value = value.substring(1, value.length - 1);
        }
      }
      map[key] = value;
    }
    return map;
  }
}
