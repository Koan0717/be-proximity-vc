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
  List<DiscordGuildOption> _guilds = const [];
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

    if (_coordinatorToken != null) {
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

  Future<void> _refreshGuilds() async {
    final token = _coordinatorToken;
    if (token == null) {
      setState(() {
        _guilds = const [];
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
      final guilds = await DiscordBotHelper.fetchBotGuilds(token);
      if (!mounted) return;
      setState(() => _guilds = guilds);

      if (guilds.isEmpty) {
        setState(() {
          _voiceChannels = const [];
          _categories = const [];
          _discordStatus = 'この Bot はまだどのサーバーにも参加していません。「招待」ボタンから参加させて再読込してください。';
        });
        return;
      }

      var targetGuildId = widget.controller.settings.guildId.trim();
      if (!guilds.any((g) => g.id == targetGuildId)) {
        targetGuildId = guilds.first.id;
        _guildCtrl.text = targetGuildId;
        await widget.controller.saveSettings(
          widget.controller.settings.copyWith(guildId: targetGuildId),
        );
      }
      await _loadChannels(token, targetGuildId);
    } catch (e) {
      if (!mounted) return;
      setState(
        () => _discordStatus = e.toString().replaceFirst('Exception: ', ''),
      );
    } finally {
      if (mounted) setState(() => _loadingDiscord = false);
    }
  }

  Future<void> _loadChannels(String token, String guildId) async {
    final channels = await DiscordBotHelper.fetchGuildChannels(token, guildId);
    if (!mounted) return;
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
      await widget.controller.saveSettings(
        widget.controller.settings.copyWith(lobbyVcId: voices.first.id),
      );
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
      _showMsg('Bot を登録しました: ${info.displayName}');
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
    final selectedGuild =
        _guilds.any((g) => g.id == c.settings.guildId) ? c.settings.guildId : null;
    final selectedLobby = _voiceChannels.any((v) => v.id == c.settings.lobbyVcId)
        ? c.settings.lobbyVcId
        : null;
    final selectedCategory =
        _categories.any((cat) => cat.id == c.settings.privateCategoryId)
            ? c.settings.privateCategoryId
            : '';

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
                if (_guilds.isNotEmpty) ...[
                  DropdownButtonFormField<String>(
                    initialValue: selectedGuild,
                    decoration: const InputDecoration(
                      labelText: 'サーバーを選択（Bot 参加済み）',
                      border: OutlineInputBorder(),
                    ),
                    items: _guilds
                        .map(
                          (g) => DropdownMenuItem(
                            value: g.id,
                            child: Text(g.name),
                          ),
                        )
                        .toList(),
                    onChanged: (val) async {
                      if (val == null) return;
                      _guildCtrl.text = val;
                      await c.saveSettings(c.settings.copyWith(guildId: val));
                      final tok = _coordinatorToken;
                      if (tok != null) {
                        setState(() => _loadingDiscord = true);
                        try {
                          await _loadChannels(tok, val);
                        } finally {
                          if (mounted) setState(() => _loadingDiscord = false);
                        }
                      }
                    },
                  ),
                  const SizedBox(height: 12),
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
                      await c.saveSettings(c.settings.copyWith(lobbyVcId: val));
                      _showMsg('振り分け VC を保存しました');
                    },
                  ),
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
                      await c.saveSettings(
                        c.settings.copyWith(privateCategoryId: safe),
                      );
                    },
                  ),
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
                    title: const Text('アプリ起動時に自動でサーバーを起動する（Windows）'),
                    subtitle: const Text('開くだけでそのまま使えるようにします'),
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
                    await c.saveSettings(
                      c.settings.copyWith(
                        guildId: _guildCtrl.text.trim(),
                        lobbyVcId: _lobbyCtrl.text.trim(),
                        privateCategoryId: _categoryCtrl.text.trim(),
                        serverNodePath: _serverPathCtrl.text.trim(),
                      ),
                    );
                    _showMsg('設定を保存しました');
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
                  '③ トークンを検証して追加 → 「招待」でサーバーに参加 → 上の「サーバー/VC を再読込」！',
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
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: CircleAvatar(child: Text('${i + 1}')),
                      title: Text(
                        b.username.isNotEmpty
                            ? b.username
                            : 'Bot #${i + 1}（未検証）',
                      ),
                      subtitle: Text(
                        '${b.isCoordinator ? "司令兼中継" : "中継専用"} / ${b.maskedToken}',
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
