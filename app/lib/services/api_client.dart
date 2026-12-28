import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:web_socket_channel/web_socket_channel.dart';
import '../models/bridge_models.dart';

class VerifiedBotInfo {
  const VerifiedBotInfo({
    required this.id,
    required this.username,
    required this.discriminator,
  });

  final String id;
  final String username;
  final String discriminator;

  String get displayName =>
      discriminator == '0' || discriminator.isEmpty ? username : '$username#$discriminator';
}

class ManagementApiClient {
  ManagementApiClient({http.Client? httpClient})
      : _http = httpClient ?? http.Client();

  final http.Client _http;

  String _normalizeBaseUrl(String baseUrl) {
    final trimmed = baseUrl.trim();
    return trimmed.endsWith('/') ? trimmed.substring(0, trimmed.length - 1) : trimmed;
  }

  Map<String, String> _headers(String authToken) {
    final map = <String, String>{'Content-Type': 'application/json'};
    if (authToken.trim().isNotEmpty) {
      map['Authorization'] = 'Bearer ${authToken.trim()}';
    }
    return map;
  }

  Future<bool> checkHealth(String baseUrl) async {
    try {
      final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/health');
      final res = await _http.get(uri).timeout(const Duration(seconds: 3));
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  Future<BridgeSnapshot> fetchStatus(String baseUrl, String authToken) async {
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/status');
    final res = await _http
        .get(uri, headers: _headers(authToken))
        .timeout(const Duration(seconds: 5));
    if (res.statusCode == 401) {
      throw Exception('認証キーが正しくありません (401)');
    }
    if (res.statusCode != 200) {
      throw Exception('状態取得に失敗しました (${res.statusCode})');
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return BridgeSnapshot.fromJson(data);
  }

  Future<MixerConfig> updateConfig(
    String baseUrl,
    String authToken,
    Map<String, dynamic> patch,
  ) async {
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/config');
    final res = await _http
        .patch(uri, headers: _headers(authToken), body: jsonEncode(patch))
        .timeout(const Duration(seconds: 5));
    if (res.statusCode != 200) {
      throw Exception('設定更新に失敗しました (${res.statusCode}): ${res.body}');
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return MixerConfig.fromJson(data['config'] as Map<String, dynamic>);
  }

  Future<void> setLink(
    String baseUrl,
    String authToken,
    String discordUserId,
    String mcName,
  ) async {
    final encodedId = Uri.encodeComponent(discordUserId.trim());
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/links/$encodedId');
    final res = await _http
        .put(
          uri,
          headers: _headers(authToken),
          body: jsonEncode({'mcName': mcName.trim()}),
        )
        .timeout(const Duration(seconds: 5));
    if (res.statusCode != 200) {
      throw Exception('紐付け登録に失敗しました (${res.statusCode})');
    }
  }

  Future<void> deleteLink(
    String baseUrl,
    String authToken,
    String discordUserId,
  ) async {
    final encodedId = Uri.encodeComponent(discordUserId.trim());
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/links/$encodedId');
    final res = await _http
        .delete(uri, headers: _headers(authToken))
        .timeout(const Duration(seconds: 5));
    if (res.statusCode != 200) {
      throw Exception('紐付け解除に失敗しました (${res.statusCode})');
    }
  }

  Future<String> spawnDummy(
    String baseUrl,
    String authToken, {
    String? playerName,
  }) async {
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/debug/dummy/spawn');
    final body = playerName != null && playerName.trim().isNotEmpty
        ? jsonEncode({'playerName': playerName.trim()})
        : '{}';
    final res = await _http
        .post(uri, headers: _headers(authToken), body: body)
        .timeout(const Duration(seconds: 8));
    if (res.statusCode != 200) {
      throw Exception('防具立ての召喚に失敗しました (${res.statusCode}): ${res.body}');
    }
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return data['playerName']?.toString() ?? '';
  }

  Future<void> clearDummy(String baseUrl, String authToken) async {
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/debug/dummy/clear');
    final res = await _http
        .post(uri, headers: _headers(authToken))
        .timeout(const Duration(seconds: 5));
    if (res.statusCode != 200) {
      throw Exception('防具立ての削除に失敗しました (${res.statusCode})');
    }
  }

  Future<void> requestShutdown(String baseUrl, String authToken) async {
    final uri = Uri.parse('${_normalizeBaseUrl(baseUrl)}/api/control/shutdown');
    final res = await _http
        .post(uri, headers: _headers(authToken))
        .timeout(const Duration(seconds: 5));
    if (res.statusCode != 200) {
      throw Exception('サーバー停止要求に失敗しました (${res.statusCode})');
    }
  }

  WebSocketChannel connectEvents(String baseUrl, String authToken) {
    final parsed = Uri.parse(_normalizeBaseUrl(baseUrl));
    final wsScheme = parsed.scheme == 'https' ? 'wss' : 'ws';
    final query = authToken.trim().isNotEmpty
        ? <String, String>{'token': authToken.trim()}
        : null;
    final wsUri = parsed.replace(
      scheme: wsScheme,
      path: '${parsed.path}/api/events'.replaceAll('//', '/'),
      queryParameters: query,
    );
    return WebSocketChannel.connect(wsUri);
  }
}

class DiscordGuildOption {
  const DiscordGuildOption({required this.id, required this.name});

  final String id;
  final String name;

  factory DiscordGuildOption.fromJson(Map<String, dynamic> json) {
    return DiscordGuildOption(
      id: json['id']?.toString() ?? '',
      name: json['name']?.toString() ?? '',
    );
  }
}

class DiscordChannelOption {
  const DiscordChannelOption({
    required this.id,
    required this.name,
    required this.type,
    this.parentId,
    this.position = 0,
  });

  final String id;
  final String name;
  final int type;
  final String? parentId;
  final int position;

  bool get isVoice => type == 2;
  bool get isCategory => type == 4;

  factory DiscordChannelOption.fromJson(Map<String, dynamic> json) {
    return DiscordChannelOption(
      id: json['id']?.toString() ?? '',
      name: json['name']?.toString() ?? '',
      type: (json['type'] as num?)?.toInt() ?? 0,
      parentId: json['parent_id']?.toString(),
      position: (json['position'] as num?)?.toInt() ?? 0,
    );
  }
}

class DiscordBotHelper {
  /// チャンネル管理 + チャンネル閲覧 + メッセージ送信 + 埋め込みリンク + メッセージ履歴 + 接続 + 発言 + メンバー移動
  static const int requiredPermissions = (1 << 4) |
      (1 << 10) |
      (1 << 11) |
      (1 << 14) |
      (1 << 16) |
      (1 << 20) |
      (1 << 21) |
      (1 << 24); // 20007952

  static const String developerPortalUrl =
      'https://discord.com/developers/applications';

  static String buildInviteUrl(String botClientId) {
    final id = Uri.encodeQueryComponent(botClientId.trim());
    return 'https://discord.com/oauth2/authorize?client_id=$id&permissions=$requiredPermissions&scope=bot%20applications.commands';
  }

  static Future<VerifiedBotInfo> verifyBotToken(
    String token, {
    http.Client? httpClient,
  }) async {
    final client = httpClient ?? http.Client();
    final shouldClose = httpClient == null;
    try {
      final res = await client
          .get(
            Uri.parse('https://discord.com/api/v10/users/@me'),
            headers: {'Authorization': 'Bot ${token.trim()}'},
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 401) {
        throw Exception('トークンが無効です。コピー漏れがないか確認してください。');
      }
      if (res.statusCode != 200) {
        throw Exception('Discord API 確認エラー (${res.statusCode})');
      }
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      return VerifiedBotInfo(
        id: data['id']?.toString() ?? '',
        username: data['username']?.toString() ?? '',
        discriminator: data['discriminator']?.toString() ?? '0',
      );
    } finally {
      if (shouldClose) client.close();
    }
  }

  static Future<List<DiscordGuildOption>> fetchBotGuilds(
    String token, {
    http.Client? httpClient,
  }) async {
    final client = httpClient ?? http.Client();
    final shouldClose = httpClient == null;
    try {
      final res = await client
          .get(
            Uri.parse('https://discord.com/api/v10/users/@me/guilds'),
            headers: {'Authorization': 'Bot ${token.trim()}'},
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 401) {
        throw Exception('Bot トークンが無効です。');
      }
      if (res.statusCode != 200) {
        throw Exception('サーバー一覧の取得に失敗しました (${res.statusCode})');
      }
      final raw = jsonDecode(res.body) as List<dynamic>;
      return raw
          .whereType<Map<String, dynamic>>()
          .map(DiscordGuildOption.fromJson)
          .where((g) => g.id.isNotEmpty)
          .toList();
    } finally {
      if (shouldClose) client.close();
    }
  }

  static Future<List<DiscordChannelOption>> fetchGuildChannels(
    String token,
    String guildId, {
    http.Client? httpClient,
  }) async {
    final client = httpClient ?? http.Client();
    final shouldClose = httpClient == null;
    try {
      final res = await client
          .get(
            Uri.parse('https://discord.com/api/v10/guilds/${guildId.trim()}/channels'),
            headers: {'Authorization': 'Bot ${token.trim()}'},
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode != 200) {
        throw Exception('チャンネル一覧の取得に失敗しました (${res.statusCode})');
      }
      final raw = jsonDecode(res.body) as List<dynamic>;
      final list = raw
          .whereType<Map<String, dynamic>>()
          .map(DiscordChannelOption.fromJson)
          .where((c) => c.id.isNotEmpty && (c.isVoice || c.isCategory))
          .toList();
      list.sort((a, b) => a.position.compareTo(b.position));
      return list;
    } finally {
      if (shouldClose) client.close();
    }
  }
}
