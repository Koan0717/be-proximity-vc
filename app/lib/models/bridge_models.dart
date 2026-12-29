import 'dart:math' as math;

enum AppMode {
  local,
  remote,
}

class Vec3 {
  const Vec3({required this.x, required this.y, required this.z});

  final double x;
  final double y;
  final double z;

  double distanceTo(Vec3 other) {
    final dx = x - other.x;
    final dy = y - other.y;
    final dz = z - other.z;
    return math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  factory Vec3.fromJson(Map<String, dynamic> json) {
    return Vec3(
      x: (json['x'] as num?)?.toDouble() ?? 0,
      y: (json['y'] as num?)?.toDouble() ?? 0,
      z: (json['z'] as num?)?.toDouble() ?? 0,
    );
  }

  Map<String, dynamic> toJson() => {'x': x, 'y': y, 'z': z};
}

class PlayerState {
  const PlayerState({
    required this.uniqueId,
    required this.name,
    required this.position,
    required this.yRot,
    required this.dimension,
    required this.isUnderwater,
    this.inCave = false,
    required this.updatedAt,
  });

  final String uniqueId;
  final String name;
  final Vec3 position;
  final double yRot;
  final int dimension;
  final bool isUnderwater;
  final bool inCave;
  final int updatedAt;

  String get dimensionLabel {
    switch (dimension) {
      case 0:
        return '現世';
      case 1:
        return 'ネザー';
      case 2:
        return 'エンド';
      default:
        return '次元($dimension)';
    }
  }

  factory PlayerState.fromJson(Map<String, dynamic> json) {
    final posRaw = json['position'];
    return PlayerState(
      uniqueId: json['uniqueId']?.toString() ?? '',
      name: json['name']?.toString() ?? '',
      position: posRaw is Map<String, dynamic>
          ? Vec3.fromJson(posRaw)
          : const Vec3(x: 0, y: 0, z: 0),
      yRot: (json['yRot'] as num?)?.toDouble() ?? 0,
      dimension: (json['dimension'] as num?)?.toInt() ?? 0,
      isUnderwater: json['isUnderwater'] == true,
      inCave: json['inCave'] == true,
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
    );
  }
}

class DummySpeakerState {
  const DummySpeakerState({
    required this.uniqueId,
    required this.name,
    required this.position,
    required this.dimension,
    required this.isUnderwater,
    required this.inCave,
    required this.updatedAt,
  });

  final String uniqueId;
  final String name;
  final Vec3 position;
  final int dimension;
  final bool isUnderwater;
  final bool inCave;
  final int updatedAt;

  /// 聞き手の位置・向きから見た防具立ての聞こえる方向の説明
  String directionFrom(PlayerState listener) {
    if (listener.dimension != dimension) return '別ディメンション';
    final dx = position.x - listener.position.x;
    final dz = position.z - listener.position.z;
    final h = math.sqrt(dx * dx + dz * dz);
    if (h < 0.2) return '真上 / 同じ位置';

    final psi = listener.yRot * math.pi / 180;
    final fx = -math.sin(psi);
    final fz = math.cos(psi);
    final rx = -math.cos(psi);
    final rz = -math.sin(psi);

    final dotRight = (dx * rx + dz * rz) / h;
    final dotForward = (dx * fx + dz * fz) / h;
    final pct = (dotRight.abs() * 100).round();

    if (dotRight.abs() < 0.2) {
      return dotForward >= 0 ? '正面' : '後ろ';
    }
    final lr = dotRight > 0 ? '右' : '左';
    final fb = dotForward < -0.35 ? '後ろ' : (dotForward > 0.35 ? '前' : '');
    return '$lr$fb ($pct%)';
  }

  factory DummySpeakerState.fromJson(Map<String, dynamic> json) {
    final posRaw = json['position'];
    return DummySpeakerState(
      uniqueId: json['uniqueId']?.toString() ?? '',
      name: json['name']?.toString() ?? 'VC_TEST',
      position: posRaw is Map<String, dynamic>
          ? Vec3.fromJson(posRaw)
          : const Vec3(x: 0, y: 0, z: 0),
      dimension: (json['dimension'] as num?)?.toInt() ?? 0,
      isUnderwater: json['isUnderwater'] == true,
      inCave: json['inCave'] == true,
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
    );
  }
}

class MixerConfig {
  const MixerConfig({
    this.minDistance = 3,
    this.maxDistance = 24,
    this.panStrength = 0.85,
    this.underwaterCutoffHz = 500,
    this.underwaterQ = 0.707,
    this.underwaterGainDb = 0,
    this.underwaterHysteresisMs = 150,
    this.gainSmoothMs = 50,
    this.filterSmoothMs = 80,
    this.caveReverbWet = 0.4,
    this.forceCaveReverb = false,
    this.wallOcclusionEnabled = true,
    this.wallOcclusionGain = 0,
    this.wallMuffleEnabled = false,
    this.wallMuffleCutoffHz = 600,
    this.dummySpeakerMode = false,
    this.dummyEchoDelayMs = 500,
    this.selfEchoDebug = false,
    this.proximityTextEnabled = true,
    this.proximityTextMuteOnly = true,
    this.proximityTextMaxDistance = 24,
    this.proximityTextWallOcclusion = true,
    this.proximityTextShowDistance = true,
    this.proximityTextShowActionbar = false,
    this.proximityTextForwardDiscord = false,
  });

  final double minDistance;
  final double maxDistance;
  final double panStrength;
  final double underwaterCutoffHz;
  final double underwaterQ;
  final double underwaterGainDb;
  final double underwaterHysteresisMs;
  final double gainSmoothMs;
  final double filterSmoothMs;
  final double caveReverbWet;
  final bool forceCaveReverb;
  final bool wallOcclusionEnabled;
  final double wallOcclusionGain;
  final bool wallMuffleEnabled;
  final double wallMuffleCutoffHz;
  final bool dummySpeakerMode;
  final double dummyEchoDelayMs;
  final bool selfEchoDebug;
  final bool proximityTextEnabled;
  final bool proximityTextMuteOnly;
  final double proximityTextMaxDistance;
  final bool proximityTextWallOcclusion;
  final bool proximityTextShowDistance;
  final bool proximityTextShowActionbar;
  final bool proximityTextForwardDiscord;

  MixerConfig copyWith({
    double? minDistance,
    double? maxDistance,
    double? panStrength,
    double? underwaterCutoffHz,
    double? underwaterQ,
    double? underwaterGainDb,
    double? underwaterHysteresisMs,
    double? gainSmoothMs,
    double? filterSmoothMs,
    double? caveReverbWet,
    bool? forceCaveReverb,
    bool? wallOcclusionEnabled,
    double? wallOcclusionGain,
    bool? wallMuffleEnabled,
    double? wallMuffleCutoffHz,
    bool? dummySpeakerMode,
    double? dummyEchoDelayMs,
    bool? selfEchoDebug,
  }) {
    return MixerConfig(
      minDistance: minDistance ?? this.minDistance,
      maxDistance: maxDistance ?? this.maxDistance,
      panStrength: panStrength ?? this.panStrength,
      underwaterCutoffHz: underwaterCutoffHz ?? this.underwaterCutoffHz,
      underwaterQ: underwaterQ ?? this.underwaterQ,
      underwaterGainDb: underwaterGainDb ?? this.underwaterGainDb,
      underwaterHysteresisMs:
          underwaterHysteresisMs ?? this.underwaterHysteresisMs,
      gainSmoothMs: gainSmoothMs ?? this.gainSmoothMs,
      filterSmoothMs: filterSmoothMs ?? this.filterSmoothMs,
      caveReverbWet: caveReverbWet ?? this.caveReverbWet,
      forceCaveReverb: forceCaveReverb ?? this.forceCaveReverb,
      wallOcclusionEnabled: wallOcclusionEnabled ?? this.wallOcclusionEnabled,
      wallOcclusionGain: wallOcclusionGain ?? this.wallOcclusionGain,
      wallMuffleEnabled: wallMuffleEnabled ?? this.wallMuffleEnabled,
      wallMuffleCutoffHz: wallMuffleCutoffHz ?? this.wallMuffleCutoffHz,
      dummySpeakerMode: dummySpeakerMode ?? this.dummySpeakerMode,
      dummyEchoDelayMs: dummyEchoDelayMs ?? this.dummyEchoDelayMs,
      selfEchoDebug: selfEchoDebug ?? this.selfEchoDebug,
    );
  }

  factory MixerConfig.fromJson(Map<String, dynamic> json) {
    return MixerConfig(
      minDistance: (json['minDistance'] as num?)?.toDouble() ?? 3,
      maxDistance: (json['maxDistance'] as num?)?.toDouble() ?? 24,
      panStrength: (json['panStrength'] as num?)?.toDouble() ?? 0.85,
      underwaterCutoffHz:
          (json['underwaterCutoffHz'] as num?)?.toDouble() ?? 500,
      underwaterQ: (json['underwaterQ'] as num?)?.toDouble() ?? 0.707,
      underwaterGainDb: (json['underwaterGainDb'] as num?)?.toDouble() ?? 0,
      underwaterHysteresisMs:
          (json['underwaterHysteresisMs'] as num?)?.toDouble() ?? 150,
      gainSmoothMs: (json['gainSmoothMs'] as num?)?.toDouble() ?? 50,
      filterSmoothMs: (json['filterSmoothMs'] as num?)?.toDouble() ?? 80,
      caveReverbWet: (json['caveReverbWet'] as num?)?.toDouble() ?? 0.4,
      forceCaveReverb: json['forceCaveReverb'] == true,
      wallOcclusionEnabled: json['wallOcclusionEnabled'] != false,
      wallOcclusionGain: (json['wallOcclusionGain'] as num?)?.toDouble() ?? 0,
      wallMuffleEnabled: json['wallMuffleEnabled'] == true,
      wallMuffleCutoffHz:
          (json['wallMuffleCutoffHz'] as num?)?.toDouble() ?? 600,
      dummySpeakerMode: json['dummySpeakerMode'] == true,
      dummyEchoDelayMs: (json['dummyEchoDelayMs'] as num?)?.toDouble() ?? 500,
      selfEchoDebug: json['selfEchoDebug'] == true,
      proximityTextEnabled: json['proximityTextEnabled'] != false,
      proximityTextMuteOnly: json['proximityTextMuteOnly'] != false,
      proximityTextMaxDistance:
          (json['proximityTextMaxDistance'] as num?)?.toDouble() ?? 24,
      proximityTextWallOcclusion: json['proximityTextWallOcclusion'] != false,
      proximityTextShowDistance: json['proximityTextShowDistance'] != false,
      proximityTextShowActionbar: json['proximityTextShowActionbar'] == true,
      proximityTextForwardDiscord: json['proximityTextForwardDiscord'] == true,
    );
  }
}

class VoiceMuteState {
  const VoiceMuteState({
    required this.selfMute,
    required this.selfDeaf,
    required this.serverMute,
    required this.serverDeaf,
  });

  final bool selfMute;
  final bool selfDeaf;
  final bool serverMute;
  final bool serverDeaf;

  bool get isMuted => selfMute || serverMute;
  bool get isDeafened => selfDeaf || serverDeaf;

  factory VoiceMuteState.fromJson(Map<String, dynamic> json) {
    return VoiceMuteState(
      selfMute: json['selfMute'] == true,
      selfDeaf: json['selfDeaf'] == true,
      serverMute: json['serverMute'] == true,
      serverDeaf: json['serverDeaf'] == true,
    );
  }
}

class RelaySlotStatus {
  const RelaySlotStatus({
    required this.index,
    required this.botId,
    this.botTag = '',
    required this.channelId,
    required this.channelName,
    required this.assignedUserId,
    required this.connected,
  });

  final int index;
  final String botId;
  final String botTag;
  final String channelId;
  final String channelName;
  final String? assignedUserId;
  final bool connected;

  factory RelaySlotStatus.fromJson(Map<String, dynamic> json) {
    return RelaySlotStatus(
      index: (json['index'] as num?)?.toInt() ?? 0,
      botId: json['botId']?.toString() ?? '',
      botTag: json['botTag']?.toString() ?? '',
      channelId: json['channelId']?.toString() ?? '',
      channelName: json['channelName']?.toString() ?? '',
      assignedUserId: json['assignedUserId']?.toString(),
      connected: json['connected'] == true,
    );
  }
}

class MixerStats {
  const MixerStats({
    required this.tickCount,
    required this.activeSpeakers,
    required this.activeListeners,
    required this.encodeErrors,
  });

  final int tickCount;
  final int activeSpeakers;
  final int activeListeners;
  final int encodeErrors;

  factory MixerStats.fromJson(Map<String, dynamic> json) {
    return MixerStats(
      tickCount: (json['tickCount'] as num?)?.toInt() ?? 0,
      activeSpeakers: (json['activeSpeakers'] as num?)?.toInt() ?? 0,
      activeListeners: (json['activeListeners'] as num?)?.toInt() ?? 0,
      encodeErrors: (json['encodeErrors'] as num?)?.toInt() ?? 0,
    );
  }
}

class BridgeSnapshot {
  const BridgeSnapshot({
    required this.engine,
    required this.mcConnected,
    this.guildId = '',
    this.lobbyVcId = '',
    this.lobbyVcName = '',
    required this.players,
    this.dummy,
    required this.slots,
    required this.links,
    required this.muteStates,
    required this.config,
    required this.stats,
    required this.updatedAt,
  });

  final String engine;
  final bool mcConnected;
  final String guildId;
  final String lobbyVcId;
  final String lobbyVcName;
  final List<PlayerState> players;
  final DummySpeakerState? dummy;
  final List<RelaySlotStatus> slots;
  final Map<String, String> links;
  final Map<String, VoiceMuteState> muteStates;
  final MixerConfig config;
  final MixerStats stats;
  final int updatedAt;

  String? discordIdForMcName(String mcName) {
    final target = mcName.trim().toLowerCase();
    for (final entry in links.entries) {
      if (entry.value.trim().toLowerCase() == target) {
        return entry.key;
      }
    }
    return null;
  }

  factory BridgeSnapshot.fromJson(Map<String, dynamic> json) {
    final playersRaw = json['players'] as List<dynamic>? ?? const [];
    final dummyRaw = json['dummy'];
    final slotsRaw = json['slots'] as List<dynamic>? ?? const [];
    final linksRaw = json['links'] as Map<String, dynamic>? ?? const {};
    final mutesRaw = json['muteStates'] as Map<String, dynamic>? ?? const {};
    final configRaw = json['config'] as Map<String, dynamic>? ?? const {};
    final statsRaw = json['stats'] as Map<String, dynamic>? ?? const {};

    return BridgeSnapshot(
      engine: json['engine']?.toString() ?? 'node',
      mcConnected: json['mcConnected'] == true,
      guildId: json['guildId']?.toString() ?? '',
      lobbyVcId: json['lobbyVcId']?.toString() ?? '',
      lobbyVcName: json['lobbyVcName']?.toString() ?? '',
      players: playersRaw
          .whereType<Map<String, dynamic>>()
          .map(PlayerState.fromJson)
          .toList(),
      dummy: dummyRaw is Map<String, dynamic>
          ? DummySpeakerState.fromJson(dummyRaw)
          : null,
      slots: slotsRaw
          .whereType<Map<String, dynamic>>()
          .map(RelaySlotStatus.fromJson)
          .toList(),
      links: linksRaw.map((k, v) => MapEntry(k, v.toString())),
      muteStates: mutesRaw.map(
        (k, v) => MapEntry(
          k,
          v is Map<String, dynamic>
              ? VoiceMuteState.fromJson(v)
              : const VoiceMuteState(
                  selfMute: false,
                  selfDeaf: false,
                  serverMute: false,
                  serverDeaf: false,
                ),
        ),
      ),
      config: MixerConfig.fromJson(configRaw),
      stats: MixerStats.fromJson(statsRaw),
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
    );
  }
}

class BotEntry {
  const BotEntry({
    required this.token,
    this.clientId = '',
    this.username = '',
    this.isCoordinator = false,
  });

  final String token;
  final String clientId;
  final String username;
  final bool isCoordinator;

  String get maskedToken {
    if (token.length <= 10) return '••••••••';
    return '${token.substring(0, 6)}••••••${token.substring(token.length - 4)}';
  }

  BotEntry copyWith({
    String? token,
    String? clientId,
    String? username,
    bool? isCoordinator,
  }) {
    return BotEntry(
      token: token ?? this.token,
      clientId: clientId ?? this.clientId,
      username: username ?? this.username,
      isCoordinator: isCoordinator ?? this.isCoordinator,
    );
  }

  Map<String, dynamic> toJson() => {
        'token': token,
        'clientId': clientId,
        'username': username,
        'isCoordinator': isCoordinator,
      };

  factory BotEntry.fromJson(Map<String, dynamic> json) {
    return BotEntry(
      token: json['token']?.toString() ?? '',
      clientId: json['clientId']?.toString() ?? '',
      username: json['username']?.toString() ?? '',
      isCoordinator: json['isCoordinator'] == true,
    );
  }
}
