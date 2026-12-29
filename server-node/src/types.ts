export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 0 = Overworld, 1 = Nether, 2 = The End */
export type DimensionId = 0 | 1 | 2 | number;

export interface PlayerState {
  uniqueId: string;
  name: string;
  position: Vec3;
  yRot: number;
  dimension: DimensionId;
  isUnderwater: boolean;
  inCave: boolean;
  updatedAt: number;
}

export interface DummySpeakerState {
  uniqueId: string;
  name: string;
  position: Vec3;
  dimension: DimensionId;
  isUnderwater: boolean;
  inCave: boolean;
  updatedAt: number;
}

export interface MixerConfig {
  minDistance: number;
  maxDistance: number;
  panStrength: number;
  underwaterCutoffHz: number;
  underwaterQ: number;
  underwaterGainDb: number;
  underwaterHysteresisMs: number;
  gainSmoothMs: number;
  filterSmoothMs: number;
  caveReverbWet: number;
  forceCaveReverb: boolean;
  wallOcclusionEnabled: boolean;
  wallOcclusionGain: number;
  wallMuffleEnabled: boolean;
  wallMuffleCutoffHz: number;
  dummySpeakerMode: boolean;
  dummyEchoDelayMs: number;
  proximityTextEnabled: boolean;
  proximityTextMuteOnly: boolean;
  proximityTextMaxDistance: number;
  proximityTextWallOcclusion: boolean;
  proximityTextShowDistance: boolean;
  proximityTextShowActionbar: boolean;
  proximityTextForwardDiscord: boolean;
}

export interface RuntimeConfig extends MixerConfig {
  /** 1人での動作確認用（自分の声をそのまま返す） */
  selfEchoDebug: boolean;
}

export const DEFAULT_MIXER_CONFIG: MixerConfig = {
  minDistance: 3,
  maxDistance: 24,
  panStrength: 0.85,
  underwaterCutoffHz: 500,
  underwaterQ: 0.707,
  underwaterGainDb: 0,
  underwaterHysteresisMs: 150,
  gainSmoothMs: 50,
  filterSmoothMs: 80,
  caveReverbWet: 0.4,
  forceCaveReverb: false,
  wallOcclusionEnabled: true,
  wallOcclusionGain: 0,
  wallMuffleEnabled: false,
  wallMuffleCutoffHz: 600,
  dummySpeakerMode: false,
  dummyEchoDelayMs: 500,
  proximityTextEnabled: true,
  proximityTextMuteOnly: true,
  proximityTextMaxDistance: 24,
  proximityTextWallOcclusion: true,
  proximityTextShowDistance: true,
  proximityTextShowActionbar: false,
  proximityTextForwardDiscord: false,
};

export interface VoiceMuteState {
  selfMute: boolean;
  selfDeaf: boolean;
  serverMute: boolean;
  serverDeaf: boolean;
}

export interface RelaySlotStatus {
  index: number;
  botId: string;
  botTag?: string;
  channelId: string;
  channelName: string;
  assignedUserId: string | null;
  connected: boolean;
}

export interface MixerStats {
  tickCount: number;
  activeSpeakers: number;
  activeListeners: number;
  encodeErrors: number;
}

export interface BridgeSnapshot {
  engine: "node";
  mcConnected: boolean;
  guildId?: string;
  lobbyVcId?: string;
  lobbyVcName?: string;
  players: PlayerState[];
  dummy: DummySpeakerState | null;
  slots: RelaySlotStatus[];
  links: Record<string, string>;
  muteStates: Record<string, VoiceMuteState>;
  config: RuntimeConfig;
  stats: MixerStats;
  updatedAt: number;
}

export function dimensionName(dimension: DimensionId): string {
  switch (dimension) {
    case 0:
      return "overworld";
    case 1:
      return "nether";
    case 2:
      return "the_end";
    default:
      return `dim(${dimension})`;
  }
}

export function makePairKey(aUniqueId: string, bUniqueId: string): string {
  return aUniqueId < bUniqueId ? `${aUniqueId}|${bUniqueId}` : `${bUniqueId}|${aUniqueId}`;
}
