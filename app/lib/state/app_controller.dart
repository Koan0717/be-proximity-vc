import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';
import '../models/bridge_models.dart';
import '../services/api_client.dart';
import '../services/local_server_runner.dart';
import '../services/secret_store.dart';

class AppController extends ChangeNotifier {
  AppController({
    SecretStore? secretStore,
    ManagementApiClient? apiClient,
  })  : _store = secretStore ?? SecretStore(),
        _api = apiClient ?? ManagementApiClient() {
    _runner = LocalServerRunner(
      onLog: _appendLog,
      onExit: (code) {
        _appendLog('[App] ローカルサーバーが終了しました (code=$code)');
        _localRunning = false;
        _disconnectEvents();
        notifyListeners();
      },
    );
  }

  static const String localApiBaseUrl = 'http://127.0.0.1:8787';
  static const int _maxLogs = 200;

  final SecretStore _store;
  final ManagementApiClient _api;
  late final LocalServerRunner _runner;

  AppSettings _settings = const AppSettings();
  BridgeSnapshot? _snapshot;
  WebSocketChannel? _channel;
  StreamSubscription<dynamic>? _wsSub;

  bool _initialized = false;
  bool _busy = false;
  bool _localRunning = false;
  bool _connected = false;
  String? _error;
  final List<String> _logs = [];

  AppSettings get settings => _settings;
  BridgeSnapshot? get snapshot => _snapshot;
  bool get initialized => _initialized;
  bool get busy => _busy;
  bool get localRunning => _localRunning;
  bool get connected => _connected;
  bool get isWindows => !kIsWeb && Platform.isWindows;
  String? get error => _error;
  List<String> get logs => List.unmodifiable(_logs);

  String get activeBaseUrl =>
      _settings.mode == AppMode.local ? localApiBaseUrl : _settings.remoteBaseUrl;
  String get activeAuthToken =>
      _settings.mode == AppMode.local ? '' : _settings.remoteAuthToken;

  Future<void> init() async {
    _settings = await _store.load();
    if (_settings.serverNodePath.isEmpty && isWindows) {
      final detected = SecretStore.detectServerNodeDir();
      if (detected != null) {
        _settings = _settings.copyWith(serverNodePath: detected);
      }
    }

    // 初回 Windows 起動時、未設定なら既存の server-node/.env を自動取り込み
    if (isWindows &&
        _settings.bots.isEmpty &&
        _settings.guildId.trim().isEmpty) {
      try {
        await importFromDotEnv();
        _appendLog('[App] 初回起動のため既存の server-node/.env から自動取り込みしました');
      } catch (_) {
        // .env が無い場合は手動設定してもらう
      }
    }

    _initialized = true;
    notifyListeners();

    // すでに起動中のローカルサーバーがあれば Bot 数一致を確認（不一致なら再起動して全 Bot を起動）
    if (_settings.mode == AppMode.local && isWindows) {
      final alive = await _api.checkHealth(localApiBaseUrl);
      if (alive) {
        try {
          final snap = await _api.fetchStatus(localApiBaseUrl, '');
          if (_runningServerMatchesSettings(snap)) {
            _appendLog('[App] すでに起動中のローカルサーバーへ接続しました');
            await _attachToApi(localApiBaseUrl, '');
          } else {
            _appendLog(
              '[App] Bot構成またはサーバー/振り分けVC設定の変更を検出しました。全 Bot で再起動します',
            );
            await startLocalServer(forceRestart: true);
          }
        } catch (_) {
          await startLocalServer(forceRestart: true);
        }
      } else if (_settings.autoStartLocal &&
          _settings.guildId.trim().isNotEmpty &&
          _settings.lobbyVcId.trim().isNotEmpty &&
          _settings.bots.isNotEmpty) {
        _appendLog('[App] アプリ起動にあわせて全 Bot (${_settings.bots.length}体) を起動します');
        await startLocalServer();
      }
    }
  }

  void clearError() {
    _error = null;
    notifyListeners();
  }

  Future<void> updateMode(AppMode mode) async {
    if (mode == AppMode.local && !isWindows) return;
    _settings = _settings.copyWith(mode: mode);
    await _store.save(_settings);
    notifyListeners();
  }

  bool _runningServerMatchesSettings(BridgeSnapshot snap) {
    if (_settings.bots.isNotEmpty && snap.slots.length != _settings.bots.length) {
      return false;
    }
    final desiredGuild = _settings.guildId.trim();
    if (desiredGuild.isNotEmpty &&
        snap.guildId.isNotEmpty &&
        snap.guildId != desiredGuild) {
      return false;
    }
    final desiredLobby = _settings.lobbyVcId.trim();
    if (desiredLobby.isNotEmpty &&
        snap.lobbyVcId.isNotEmpty &&
        snap.lobbyVcId != desiredLobby) {
      return false;
    }
    return true;
  }

  Future<bool> saveSettings(
    AppSettings next, {
    bool restartIfRunning = false,
  }) async {
    final prev = _settings;
    final serverConfigChanged = prev.guildId.trim() != next.guildId.trim() ||
        prev.lobbyVcId.trim() != next.lobbyVcId.trim() ||
        prev.privateCategoryId.trim() != next.privateCategoryId.trim() ||
        prev.serverNodePath.trim() != next.serverNodePath.trim();

    _settings = next;
    await _store.save(_settings);
    notifyListeners();

    if (restartIfRunning &&
        serverConfigChanged &&
        isWindows &&
        _settings.mode == AppMode.local &&
        (_localRunning || _connected) &&
        _settings.guildId.trim().isNotEmpty &&
        _settings.lobbyVcId.trim().isNotEmpty &&
        _settings.bots.isNotEmpty) {
      await restartLocalServer();
      return true;
    }
    return false;
  }

  Future<void> restartLocalServer() => startLocalServer(forceRestart: true);

  Future<void> startLocalServer({bool forceRestart = false}) async {
    if (!isWindows) {
      _error = 'ローカル起動は Windows 版でのみ利用できます。';
      notifyListeners();
      return;
    }
    _error = null;
    _busy = true;
    notifyListeners();

    try {
      // 既に起動中のサーバーがある場合、Bot数が一致していて強制再起動でなければそのまま接続
      if (await _api.checkHealth(localApiBaseUrl)) {
        var shouldRestart = forceRestart;
        if (!shouldRestart) {
          try {
            final snap = await _api.fetchStatus(localApiBaseUrl, '');
            if (!_runningServerMatchesSettings(snap)) {
              shouldRestart = true;
            }
          } catch (_) {
            shouldRestart = true;
          }
        }

        if (!shouldRestart) {
          _appendLog('[App] 既存のローカルサーバー (127.0.0.1:8787) に接続しました');
          await _attachToApi(localApiBaseUrl, '');
          return;
        }

        _appendLog('[App] Bot構成を反映するためローカルサーバーを再起動しています...');
        _disconnectEvents();
        if (_runner.isRunning) {
          await _runner.stop();
        } else {
          try {
            await _api.requestShutdown(localApiBaseUrl, '');
          } catch (_) {
            // 古いサーバーで shutdown 未対応の場合はそのまま待機チェックへ
          }
        }
        for (var i = 0; i < 20; i++) {
          if (!await _api.checkHealth(localApiBaseUrl)) break;
          await Future<void>.delayed(const Duration(milliseconds: 250));
        }
        if (await _api.checkHealth(localApiBaseUrl)) {
          throw Exception(
            '起動中の古いサーバーを終了できませんでした。先に別ウィンドウのサーバーを閉じてからもう一度お試しください。',
          );
        }
      }

      final dir = SecretStore.detectServerNodeDir(_settings.serverNodePath);
      if (dir == null) {
        throw Exception('server-node フォルダが見つかりません。「Bot設定」でパスを指定してください。');
      }

      final envOverrides = <String, String>{
        'API_HOST': '127.0.0.1',
        'API_PORT': '8787',
      };
      final secrets = <String>[];

      if (_settings.guildId.trim().isNotEmpty) {
        envOverrides['DISCORD_GUILD_ID'] = _settings.guildId.trim();
      }
      if (_settings.lobbyVcId.trim().isNotEmpty) {
        envOverrides['DISCORD_LOBBY_VC_ID'] = _settings.lobbyVcId.trim();
      }
      if (_settings.privateCategoryId.trim().isNotEmpty) {
        envOverrides['DISCORD_PRIVATE_CATEGORY_ID'] =
            _settings.privateCategoryId.trim();
      }

      if (_settings.bots.isNotEmpty) {
        final coordinator = _settings.bots.firstWhere(
          (b) => b.isCoordinator,
          orElse: () => _settings.bots.first,
        );
        final relays = _settings.bots
            .where((b) => b.token != coordinator.token)
            .map((b) => b.token.trim())
            .where((t) => t.isNotEmpty)
            .toList();

        envOverrides['DISCORD_COORDINATOR_TOKEN'] = coordinator.token.trim();
        envOverrides['DISCORD_RELAY_TOKENS'] = relays.join(',');
        envOverrides['COORDINATOR_AS_RELAY'] = 'true';
        secrets.add(coordinator.token);
        secrets.addAll(relays);
      }

      _appendLog('[App] ローカルサーバーを起動しています: $dir');
      await _runner.start(
        serverNodeDir: dir,
        envOverrides: envOverrides,
        secretsToRedact: secrets,
      );
      _localRunning = true;
      notifyListeners();

      // 最大 15 秒待って API が応答したら WebSocket へ接続
      var ready = false;
      for (var i = 0; i < 30; i++) {
        if (!_localRunning) break;
        if (await _api.checkHealth(localApiBaseUrl)) {
          ready = true;
          break;
        }
        await Future<void>.delayed(const Duration(milliseconds: 500));
      }
      if (!ready) {
        throw Exception('ローカルサーバーの応答待機がタイムアウトしました。ログを確認してください。');
      }
      await _attachToApi(localApiBaseUrl, '');
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      _appendLog('[ERR] $_error');
    } finally {
      _busy = false;
      notifyListeners();
    }
  }

  Future<void> stopLocalServer() async {
    _busy = true;
    notifyListeners();
    try {
      _disconnectEvents();
      if (_runner.isRunning) {
        await _runner.stop();
      } else if (_connected && _settings.mode == AppMode.local) {
        try {
          await _api.requestShutdown(localApiBaseUrl, '');
        } catch (_) {
          // ignore
        }
      }
      _localRunning = false;
      _connected = false;
      _snapshot = null;
    } finally {
      _busy = false;
      notifyListeners();
    }
  }

  Future<void> connectRemote({
    required String baseUrl,
    required String authToken,
  }) async {
    _error = null;
    _busy = true;
    notifyListeners();

    try {
      _settings = _settings.copyWith(
        mode: AppMode.remote,
        remoteBaseUrl: baseUrl.trim(),
        remoteAuthToken: authToken.trim(),
      );
      await _store.save(_settings);
      await _attachToApi(_settings.remoteBaseUrl, _settings.remoteAuthToken);
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      _connected = false;
    } finally {
      _busy = false;
      notifyListeners();
    }
  }

  void disconnect() {
    _disconnectEvents();
    _connected = false;
    _snapshot = null;
    notifyListeners();
  }

  Future<void> _attachToApi(String baseUrl, String authToken) async {
    _disconnectEvents();
    final snap = await _api.fetchStatus(baseUrl, authToken);
    _snapshot = snap;
    _connected = true;

    final ch = _api.connectEvents(baseUrl, authToken);
    _channel = ch;
    _wsSub = ch.stream.listen(
      (event) {
        try {
          final map = jsonDecode(event.toString()) as Map<String, dynamic>;
          _snapshot = BridgeSnapshot.fromJson(map);
          _connected = true;
          notifyListeners();
        } catch (_) {
          // ignore malformed frame
        }
      },
      onError: (_) {
        _connected = false;
        notifyListeners();
      },
      onDone: () {
        _connected = false;
        notifyListeners();
      },
    );
    notifyListeners();
  }

  void _disconnectEvents() {
    _wsSub?.cancel();
    _wsSub = null;
    _channel?.sink.close();
    _channel = null;
  }

  Future<void> updateMixerConfig(Map<String, dynamic> patch) async {
    if (!_connected) {
      _error = 'サーバーに接続していません。';
      notifyListeners();
      return;
    }
    try {
      final updated = await _api.updateConfig(activeBaseUrl, activeAuthToken, patch);
      if (_snapshot != null) {
        _snapshot = BridgeSnapshot(
          engine: _snapshot!.engine,
          mcConnected: _snapshot!.mcConnected,
          guildId: _snapshot!.guildId,
          lobbyVcId: _snapshot!.lobbyVcId,
          lobbyVcName: _snapshot!.lobbyVcName,
          players: _snapshot!.players,
          dummy: _snapshot!.dummy,
          slots: _snapshot!.slots,
          links: _snapshot!.links,
          muteStates: _snapshot!.muteStates,
          config: updated,
          stats: _snapshot!.stats,
          updatedAt: _snapshot!.updatedAt,
        );
      }
      _error = null;
      notifyListeners();
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> setPlayerLink(String discordUserId, String mcName) async {
    if (!_connected) return;
    try {
      await _api.setLink(activeBaseUrl, activeAuthToken, discordUserId, mcName);
      _error = null;
      await _refreshStatusOnce();
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> removePlayerLink(String discordUserId) async {
    if (!_connected) return;
    try {
      await _api.deleteLink(activeBaseUrl, activeAuthToken, discordUserId);
      _error = null;
      await _refreshStatusOnce();
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<String?> spawnDummy({String? playerName}) async {
    if (!_connected) {
      _error = 'サーバーに接続していません。';
      notifyListeners();
      return null;
    }
    try {
      final spawnedAt = await _api.spawnDummy(
        activeBaseUrl,
        activeAuthToken,
        playerName: playerName,
      );
      _error = null;
      _appendLog('[Debug] 防具立て (VC_TEST) を $spawnedAt の位置に召喚しました');
      await _refreshStatusOnce();
      return spawnedAt;
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
      return null;
    }
  }

  Future<void> clearDummy() async {
    if (!_connected) return;
    try {
      await _api.clearDummy(activeBaseUrl, activeAuthToken);
      _error = null;
      _appendLog('[Debug] 防具立て (VC_TEST) を削除しました');
      await _refreshStatusOnce();
    } catch (e) {
      _error = e.toString().replaceFirst('Exception: ', '');
      notifyListeners();
    }
  }

  Future<void> _refreshStatusOnce() async {
    try {
      _snapshot = await _api.fetchStatus(activeBaseUrl, activeAuthToken);
      notifyListeners();
    } catch (_) {
      // ignore
    }
  }

  Future<String> importFromDotEnv() async {
    final dir = SecretStore.detectServerNodeDir(_settings.serverNodePath);
    if (dir == null) {
      throw Exception('server-node フォルダが見つかりません。');
    }
    final env = await SecretStore.readDotEnvFile(dir);
    final guildId = env['DISCORD_GUILD_ID'] ?? _settings.guildId;
    final lobbyVcId = (env['DISCORD_LOBBY_VC_ID']?.isNotEmpty == true
            ? env['DISCORD_LOBBY_VC_ID']
            : env['DISCORD_VOICE_CHANNEL_ID']) ??
        _settings.lobbyVcId;
    final privateCat = env['DISCORD_PRIVATE_CATEGORY_ID'] ?? _settings.privateCategoryId;

    final coordToken = (env['DISCORD_COORDINATOR_TOKEN']?.isNotEmpty == true
            ? env['DISCORD_COORDINATOR_TOKEN']
            : env['DISCORD_TOKEN']) ??
        '';
    final relayRaw = env['DISCORD_RELAY_TOKENS'] ?? '';
    final relayTokens = relayRaw
        .split(',')
        .map((s) => s.trim())
        .where((s) => s.isNotEmpty)
        .toList();

    final bots = <BotEntry>[];
    if (coordToken.isNotEmpty) {
      bots.add(BotEntry(token: coordToken, isCoordinator: true));
    }
    for (final tok in relayTokens) {
      if (tok == coordToken) continue;
      bots.add(BotEntry(token: tok, isCoordinator: false));
    }

    _settings = _settings.copyWith(
      serverNodePath: dir,
      guildId: guildId,
      lobbyVcId: lobbyVcId,
      privateCategoryId: privateCat,
      bots: bots.isNotEmpty ? bots : _settings.bots,
    );
    await _store.save(_settings);
    notifyListeners();
    return '.env から設定を取り込みました (Bot ${bots.length}体)';
  }

  Future<void> addOrUpdateBot(BotEntry entry) async {
    final list = List<BotEntry>.from(_settings.bots);
    final existingIdx = list.indexWhere((b) => b.token == entry.token);
    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      final isFirst = list.isEmpty;
      list.add(entry.copyWith(isCoordinator: isFirst ? true : entry.isCoordinator));
    }
    _settings = _settings.copyWith(bots: list);
    await _store.save(_settings);
    notifyListeners();

    // 追加した Bot もすぐオンラインにするため、ローカル設定が揃っていれば自動再起動
    if (isWindows &&
        _settings.mode == AppMode.local &&
        _settings.guildId.trim().isNotEmpty &&
        _settings.lobbyVcId.trim().isNotEmpty &&
        (_localRunning || _connected || _settings.autoStartLocal)) {
      await restartLocalServer();
    }
  }

  Future<void> removeBotAt(int index) async {
    final list = List<BotEntry>.from(_settings.bots);
    if (index < 0 || index >= list.length) return;
    final removedWasCoord = list[index].isCoordinator;
    list.removeAt(index);
    if (removedWasCoord && list.isNotEmpty) {
      list[0] = list[0].copyWith(isCoordinator: true);
    }
    _settings = _settings.copyWith(bots: list);
    await _store.save(_settings);
    notifyListeners();

    if (isWindows &&
        _settings.mode == AppMode.local &&
        list.isNotEmpty &&
        _settings.guildId.trim().isNotEmpty &&
        _settings.lobbyVcId.trim().isNotEmpty &&
        (_localRunning || _connected)) {
      await restartLocalServer();
    }
  }

  void _appendLog(String line) {
    _logs.add(line);
    if (_logs.length > _maxLogs) {
      _logs.removeRange(0, _logs.length - _maxLogs);
    }
    notifyListeners();
  }

  @override
  void dispose() {
    _disconnectEvents();
    unawaited(_runner.stop());
    super.dispose();
  }
}
