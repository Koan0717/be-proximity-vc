import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/bridge_models.dart';
import '../services/api_client.dart';
import '../state/app_controller.dart';

class BotsScreen extends StatefulWidget {
  const BotsScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<BotsScreen> createState() => _BotsScreenState();
}

class _BotsScreenState extends State<BotsScreen> {
  late final TextEditingController _guildCtrl;
  late final TextEditingController _lobbyCtrl;
  late final TextEditingController _categoryCtrl;
  late final TextEditingController _serverPathCtrl;
  final _newTokenCtrl = TextEditingController();

  bool _verifying = false;
  bool _loadingDiscord = false;

  final Map<String, Set<String>> _botGuildIds = {};
  final Map<String, String> _guildNames = {};
  List<DiscordChannelOption> _voiceChannels = const [];
  List<DiscordChannelOption> _categories = const [];
  String? _discordStatus;

  @override
  void initState() {
    super.initState();
    final s = widget.controller.settings;
    _guildCtrl = TextEditingController(text: s.guildId);
    _lobbyCtrl = TextEditingController(text: s.lobbyVcId);
    _categoryCtrl = TextEditingController(text: s.privateCategoryId);
    _serverPathCtrl = TextEditingController(text: s.serverNodePath);

    if (s.bots.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _refreshGuilds());
    }
  }

  @override
  void dispose() {
    _guildCtrl.dispose();
    _lobbyCtrl.dispose();
    _categoryCtrl.dispose();
    _serverPathCtrl.dispose();
    _newTokenCtrl.dispose();
    super.dispose();
  }

  String? get _coordinatorToken {
    final bots = widget.controller.settings.bots;
    if (bots.isEmpty) return null;
    final coord = bots.firstWhere(
      (b) => b.isCoordinator,
      orElse: () => bots.first,
    );
    return coord.token.trim().isEmpty ? null : coord.token.trim();
  }

  int _joinedCountForGuild(String guildId) {
    var count = 0;
    for (final bot in widget.controller.settings.bots) {
      if (_botGuildIds[bot.token]?.contains(guildId) == true) {
        count++;
      }
    }
    return count;
  }

  List<String> _allKnownGuildIds() {
    final ids = <String>{..._guildNames.keys};
    final current = widget.controller.settings.guildId.trim();
    if (current.isNotEmpty) ids.add(current);
    return ids.toList();
  }

  bool _isBotOnline(BotEntry bot, int index) {
    final slots = widget.controller.snapshot?.slots;
    if (slots == null) return false;
    if (bot.clientId.isNotEmpty) {
      return slots.any((s) => s.botId == bot.clientId);
    }
    return index < slots.length && slots[index].botId.isNotEmpty;
  }

  Future<void> _refreshGuilds() async {
    final bots = widget.controller.settings.bots;
    if (bots.isEmpty) {
      setState(() {
        _botGuildIds.clear();
        _guildNames.clear();
        _voiceChannels = const [];
        _categories = const [];
        _discordStatus = '先に Bot トークンを追加するとサーバー一覧が自動で表示されます。';
      });
      return;
    }

    setState(() {
      _loadingDiscord = true;
      _discordStatus = null;
    });

    try {
      final nextBotGuilds = <String, Set<String>>{};
      final nextNames = <String, String>{};
      final errors = <String>[];

      await Future.wait(
        bots.map((bot) async {
          try {
            final guilds = await DiscordBotHelper.fetchBotGuilds(bot.token);
            nextBotGuilds[bot.token] = guilds.map((g) => g.id).toSet();
            for (final g in guilds) {
              nextNames[g.id] = g.name;
            }
          } catch (e) {
            nextBotGuilds[bot.token] = <String>{};
            errors.add(e.toString().replaceFirst('Exception: ', ''));
          }
        }),
      );

      if (!mounted) return;
      setState(() {
        _botGuildIds
          ..clear()
          ..addAll(nextBotGuilds);
        _guildNames
          ..clear()
          ..addAll(nextNames);
      });

      if (nextNames.isEmpty) {
        setState(() {
          _voiceChannels = const [];
          _categories = const [];
          _discordStatus = errors.isNotEmpty
              ? errors.first
              : 'どの Bot もまだサーバーに参加していません。「招待」ボタンから参加させて再読込してください。';
        });
        return;
      }

      var targetGuildId = widget.controller.settings.guildId.trim();
      if (!nextNames.containsKey(targetGuildId)) {
        targetGuildId = nextNames.keys.first;
        _guildCtrl.text = targetGuildId;
        await widget.controller.saveSettings(
          widget.controller.settings.copyWith(guildId: targetGuildId),
        );
      }

      final coordToken = _coordinatorToken;
      if (coordToken != null &&
          _botGuildIds[coordToken]?.contains(targetGuildId) == true) {
        await _loadChannels(coordToken, targetGuildId);
      } else {
        setState(() {
          _voiceChannels = const [];
          _categories = const [];
          _discordStatus = '司令 Bot がこのサーバーに未参加のため、VC 一覧を取得できません。「招待」から参加させてください。';
        });
      }
    } finally {
      if (mounted) setState(() => _loadingDiscord = false);
    }
  }

  Future<bool> _loadChannels(
    String token,
    String guildId, {
    bool restartIfAutoSelected = false,
  }) async {
    try {
      final channels = await DiscordBotHelper.fetchGuildChannels(token, guildId);
      if (!mounted) return false;
      final voices = channels.where((c) => c.isVoice).toList();
      final cats = channels.where((c) => c.isCategory).toList();

      setState(() {
        _voiceChannels = voices;
        _categories = cats;
        _discordStatus = null;
      });

      final currentLobby = widget.controller.settings.lobbyVcId.trim();
      if (voices.isNotEmpty && !voices.any((v) => v.id == currentLobby)) {
        _lobbyCtrl.text = voices.first.id;
        return await widget.controller.saveSettings(
          widget.controller.settings.copyWith(lobbyVcId: voices.first.id),
          restartIfRunning: restartIfAutoSelected,
        );
      }
      return false;
    } catch (e) {
      if (!mounted) return false;
      setState(
        () => _discordStatus = e.toString().replaceFirst('Exception: ', ''),
      );
      return false;
    }
  }

  Future<void> _openPortalAndCopyName() async {
    final nextNum = widget.controller.settings.bots.length + 1;
    final suggestedName = 'be-vc-relay-$nextNum';
    await Clipboard.setData(ClipboardData(text: suggestedName));
    final uri = Uri.parse(DiscordBotHelper.developerPortalUrl);
    await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!mounted) return;
    _showMsg('おすすめ名「$suggestedName」をコピーして作成画面を開きました');
  }

  Future<void> _verifyAndAddToken() async {
    var token = _newTokenCtrl.text.trim();
    if (token.isEmpty) {
      final clip = await Clipboard.getData(Clipboard.kTextPlain);
      token = clip?.text?.trim() ?? '';
    }
    if (token.isEmpty) {
      _showMsg('Bot トークンを貼り付けてください。');
      return;
    }

    setState(() => _verifying = true);
    try {
      final info = await DiscordBotHelper.verifyBotToken(token);
      await widget.controller.addOrUpdateBot(
        BotEntry(
          token: token,
          clientId: info.id,
          username: info.displayName,
        ),
      );
      _newTokenCtrl.clear();
      _showMsg('Bot を登録して全 Bot の再起動を開始しました: ${info.displayName}');
      await _refreshGuilds();
    } catch (e) {
      _showMsg(e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  Future<void> _inviteBot(BotEntry bot) async {
    var clientId = bot.clientId;
    if (clientId.isEmpty) {
      try {
        final info = await DiscordBotHelper.verifyBotToken(bot.token);
        clientId = info.id;
        await widget.controller.addOrUpdateBot(
          bot.copyWith(clientId: info.id, username: info.displayName),
        );
      } catch (e) {
        _showMsg(e.toString().replaceFirst('Exception: ', ''));
        return;
      }
    }
    final uri = Uri.parse(DiscordBotHelper.buildInviteUrl(clientId));
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  void _showMsg(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final bots = c.settings.bots;
    final allGuildIds = _allKnownGuildIds();
    final selectedGuild = allGuildIds.contains(c.settings.guildId)
        ? c.settings.guildId
        : null;
    final selectedLobby = _voiceChannels.any((v) => v.id == c.settings.lobbyVcId)
        ? c.settings.lobbyVcId
        : null;
    final selectedCategory =
        _categories.any((cat) => cat.id == c.settings.privateCategoryId)
            ? c.settings.privateCategoryId
            : '';

    final selectedJoinedCount =
        selectedGuild != null ? _joinedCountForGuild(selectedGuild) : 0;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      'Discord サーバー・振り分け VC 設定',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    OutlinedButton.icon(
                      onPressed: _loadingDiscord ? null : _refreshGuilds,
                      icon: const Icon(Icons.refresh, size: 18),
                      label: Text(_loadingDiscord ? '取得中...' : 'サーバー/VC を再読込'),
                    ),
                    if (c.isWindows && c.settings.mode == AppMode.local)
                      OutlinedButton.icon(
                        onPressed: c.busy ? null : c.restartLocalServer,
                        icon: const Icon(Icons.restart_alt, size: 18),
                        label: const Text('全 Bot を再起動'),
                      ),
                    if (c.isWindows)
                      OutlinedButton.icon(
                        onPressed: () async {
                          try {
                            final msg = await c.importFromDotEnv();
                            _guildCtrl.text = c.settings.guildId;
                            _lobbyCtrl.text = c.settings.lobbyVcId;
                            _categoryCtrl.text = c.settings.privateCategoryId;
                            _serverPathCtrl.text = c.settings.serverNodePath;
                            _showMsg(msg);
                            await _refreshGuilds();
                          } catch (e) {
                            _showMsg(
                              e.toString().replaceFirst('Exception: ', ''),
                            );
                          }
                        },
                        icon: const Icon(Icons.file_download, size: 18),
                        label: const Text('既存の .env から取り込む'),
                      ),
                  ],
                ),
                if (_discordStatus != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    _discordStatus!,
                    style: const TextStyle(fontSize: 12, color: Colors.amberAccent),
                  ),
                ],
                const SizedBox(height: 12),
                if (allGuildIds.isNotEmpty) ...[
                  DropdownButtonFormField<String>(
                    initialValue: selectedGuild,
                    decoration: const InputDecoration(
                      labelText: 'サーバーを選択（加入状況つき）',
                      border: OutlineInputBorder(),
                    ),
                    items: allGuildIds.map((gid) {
                      final name = _guildNames[gid] ?? gid;
                      final joined = _joinedCountForGuild(gid);
                      final total = bots.length;
                      final badge = total == 0 || joined == 0
                          ? '❌ 未参加'
                          : (joined == total
                              ? '✅ 全 $joined/$total 体参加済み'
                              : '⚠️ $joined/$total 体のみ参加');
                      return DropdownMenuItem(
                        value: gid,
                        child: Text('$badge ・ $name'),
                      );
                    }).toList(),
                    onChanged: (val) async {
                      if (val == null) return;
                      final guildChanged = val != c.settings.guildId.trim();
                      _guildCtrl.text = val;
                      await c.saveSettings(c.settings.copyWith(guildId: val));
                      final tok = _coordinatorToken;
                      if (tok != null &&
                          _botGuildIds[tok]?.contains(val) == true) {
                        var restarted = false;
                        setState(() => _loadingDiscord = true);
                        try {
                          restarted = await _loadChannels(
                            tok,
                            val,
                            restartIfAutoSelected: true,
                          );
                        } finally {
                          if (mounted) setState(() => _loadingDiscord = false);
                        }
                        if (!restarted &&
                            guildChanged &&
                            c.isWindows &&
                            c.settings.mode == AppMode.local &&
                            (c.localRunning || c.connected) &&
                            c.settings.lobbyVcId.trim().isNotEmpty &&
                            c.settings.bots.isNotEmpty) {
                          await c.restartLocalServer();
                          _showMsg('サーバー変更を全 Bot に反映しました');
                        } else if (restarted) {
                          _showMsg('サーバー変更を全 Bot に反映しました');
                        }
                      } else {
                        setState(() {
                          _voiceChannels = const [];
                          _categories = const [];
                        });
                      }
                    },
                  ),
                  if (selectedGuild != null && bots.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        Icon(
                          selectedJoinedCount == bots.length
                              ? Icons.check_circle
                              : Icons.warning_amber_rounded,
                          size: 16,
                          color: selectedJoinedCount == bots.length
                              ? Colors.greenAccent
                              : Colors.amberAccent,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            selectedJoinedCount == bots.length
                                ? '登録済み Bot 全 ${bots.length} 体がこのサーバーに参加しています。'
                                : selectedJoinedCount == 0
                                    ? 'このサーバーにはまだ Bot が参加していません。「招待」から追加してください。'
                                    : '未参加の Bot が ${bots.length - selectedJoinedCount} 体あります。下の「招待」ボタンから参加させてください。',
                            style: TextStyle(
                              fontSize: 12,
                              color: selectedJoinedCount == bots.length
                                  ? Colors.greenAccent
                                  : Colors.amberAccent,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                  const SizedBox(height: 12),
                  if (_voiceChannels.isNotEmpty)
                    DropdownButtonFormField<String>(
                      initialValue: selectedLobby,
                      decoration: const InputDecoration(
                        labelText: '振り分け VC（みんなに入ってもらう VC）',
                        border: OutlineInputBorder(),
                      ),
                      items: _voiceChannels
                          .map(
                            (v) => DropdownMenuItem(
                              value: v.id,
                              child: Text('🔊 ${v.name}'),
                            ),
                          )
                          .toList(),
                      onChanged: (val) async {
                        if (val == null) return;
                        _lobbyCtrl.text = val;
                        final restarted = await c.saveSettings(
                          c.settings.copyWith(lobbyVcId: val),
                          restartIfRunning: true,
                        );
                        _showMsg(
                          restarted
                              ? '振り分け VC を保存して全 Bot に反映しました'
                              : '振り分け VC を保存しました',
                        );
                      },
                    ),
                  if (_voiceChannels.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    DropdownButtonFormField<String>(
                      initialValue: selectedCategory,
                      decoration: const InputDecoration(
                        labelText: '個別 VC を作るカテゴリ（任意）',
                        border: OutlineInputBorder(),
                      ),
                      items: [
                        const DropdownMenuItem(
                          value: '',
                          child: Text('振り分け VC と同じカテゴリ（自動）'),
                        ),
                        ..._categories.map(
                          (cat) => DropdownMenuItem(
                            value: cat.id,
                            child: Text('📁 ${cat.name}'),
                          ),
                        ),
                      ],
                      onChanged: (val) async {
                        final safe = val ?? '';
                        _categoryCtrl.text = safe;
                        final restarted = await c.saveSettings(
                          c.settings.copyWith(privateCategoryId: safe),
                          restartIfRunning: true,
                        );
                        if (restarted) {
                          _showMsg('カテゴリ設定を全 Bot に反映しました');
                        }
                      },
                    ),
                  ],
                ],
                const SizedBox(height: 8),
                ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: const Text(
                    'ID を直接入力する（手動設定）',
                    style: TextStyle(fontSize: 13),
                  ),
                  children: [
                    const SizedBox(height: 8),
                    TextField(
                      controller: _guildCtrl,
                      decoration: const InputDecoration(
                        labelText: 'サーバー ID (DISCORD_GUILD_ID)',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _lobbyCtrl,
                      decoration: const InputDecoration(
                        labelText: '振り分け VC のチャンネル ID',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _categoryCtrl,
                      decoration: const InputDecoration(
                        labelText: '個別 VC を作るカテゴリ ID（任意）',
                        border: OutlineInputBorder(),
                      ),
                    ),
                  ],
                ),
                if (c.isWindows) ...[
                  const SizedBox(height: 12),
                  TextField(
                    controller: _serverPathCtrl,
                    decoration: const InputDecoration(
                      labelText: 'server-node フォルダのパス（ローカル起動用）',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 4),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('アプリ起動時に全 Bot を自動で起動する（Windows）'),
                    subtitle: const Text('親 Bot だけでなく 2 体目以降も一緒に立ち上げます'),
                    value: c.settings.autoStartLocal,
                    onChanged: (v) async {
                      await c.saveSettings(
                        c.settings.copyWith(autoStartLocal: v),
                      );
                    },
                  ),
                ],
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: () async {
                    final restarted = await c.saveSettings(
                      c.settings.copyWith(
                        guildId: _guildCtrl.text.trim(),
                        lobbyVcId: _lobbyCtrl.text.trim(),
                        privateCategoryId: _categoryCtrl.text.trim(),
                        serverNodePath: _serverPathCtrl.text.trim(),
                      ),
                      restartIfRunning: true,
                    );
                    _showMsg(
                      restarted
                          ? '設定を保存して全 Bot に反映しました'
                          : '設定を保存しました',
                    );
                  },
                  icon: const Icon(Icons.save),
                  label: const Text('基本設定を保存'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'かんたん Bot 追加ウィザード',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                const Text(
                  '同時接続できる最大人数 = 登録した Bot の数です。\n'
                  '① 下のボタンで作成ページを開く（おすすめ名も自動コピー）\n'
                  '② New Application → Bot → Reset Token でコピー\n'
                  '③ トークンを検証して追加すると自動で再起動してオンラインになります。',
                  style: TextStyle(fontSize: 13, color: Colors.white70),
                ),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: _openPortalAndCopyName,
                  icon: const Icon(Icons.open_in_new),
                  label: const Text('Discord Developer Portal を開く'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _newTokenCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Bot トークン（空のまま押すとクリップボードから自動貼付）',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _verifying ? null : _verifyAndAddToken,
                  icon: const Icon(Icons.verified_user),
                  label: Text(_verifying ? '確認中...' : 'トークンを検証して追加'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '登録済みの Bot (${bots.length}体 / 最大 ${bots.length}人同時通話)',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                if (bots.isEmpty)
                  const Text(
                    'まだ Bot が登録されていません。',
                    style: TextStyle(color: Colors.white70),
                  )
                else
                  ...List.generate(bots.length, (i) {
                    final b = bots[i];
                    final isJoined = selectedGuild != null &&
                        _botGuildIds[b.token]?.contains(selectedGuild) == true;
                    final joinChecked = _botGuildIds.containsKey(b.token);
                    final isOnline = _isBotOnline(b, i);
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: CircleAvatar(child: Text('${i + 1}')),
                      title: Text(
                        b.username.isNotEmpty
                            ? b.username
                            : 'Bot #${i + 1}（未検証）',
                      ),
                      subtitle: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${b.isCoordinator ? "司令兼中継" : "中継専用"} / ${b.maskedToken}',
                          ),
                          const SizedBox(height: 4),
                          Wrap(
                            spacing: 6,
                            runSpacing: 4,
                            children: [
                              Chip(
                                visualDensity: VisualDensity.compact,
                                avatar: Icon(
                                  isOnline
                                      ? Icons.circle
                                      : Icons.circle_outlined,
                                  size: 12,
                                  color: isOnline
                                      ? Colors.greenAccent
                                      : Colors.grey,
                                ),
                                label: Text(
                                  isOnline ? 'オンライン' : 'オフライン',
                                  style: const TextStyle(fontSize: 11),
                                ),
                              ),
                              if (selectedGuild != null && joinChecked)
                                Chip(
                                  visualDensity: VisualDensity.compact,
                                  avatar: Icon(
                                    isJoined
                                        ? Icons.check_circle
                                        : Icons.warning_amber_rounded,
                                    size: 14,
                                    color: isJoined
                                        ? Colors.greenAccent
                                        : Colors.amberAccent,
                                  ),
                                  label: Text(
                                    isJoined ? 'サーバー参加済み' : '未参加（招待が必要）',
                                    style: const TextStyle(fontSize: 11),
                                  ),
                                ),
                            ],
                          ),
                        ],
                      ),
                      trailing: Wrap(
                        spacing: 4,
                        children: [
                          TextButton.icon(
                            onPressed: () => _inviteBot(b),
                            icon: const Icon(Icons.group_add, size: 18),
                            label: const Text('招待'),
                          ),
                          IconButton(
                            tooltip: '削除',
                            icon: const Icon(Icons.delete_outline),
                            onPressed: () => c.removeBotAt(i),
                          ),
                        ],
                      ),
                    );
                  }),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
