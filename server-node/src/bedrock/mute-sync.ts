import type { BedrockWsBridge } from "../bedrock/ws-server.js";
import type { LinkStore } from "../store/link-store.js";
import type { VoiceMuteState } from "../types.js";

const RESEND_INTERVAL_MS = 1500;

export class MuteSyncManager {
  private readonly bridge: BedrockWsBridge;
  private readonly linkStore: LinkStore;
  private readonly states = new Map<string, VoiceMuteState>();
  private timer: NodeJS.Timeout | null = null;

  constructor(bridge: BedrockWsBridge, linkStore: LinkStore) {
    this.bridge = bridge;
    this.linkStore = linkStore;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.resendMutedActionbars();
    }, RESEND_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getMuteStates(): ReadonlyMap<string, VoiceMuteState> {
    return this.states;
  }

  getAllMuteStates(): Record<string, VoiceMuteState> {
    const out: Record<string, VoiceMuteState> = {};
    for (const [id, st] of this.states.entries()) {
      out[id] = { ...st };
    }
    return out;
  }

  async updateMuteState(userId: string, next: VoiceMuteState): Promise<void> {
    const prev = this.states.get(userId);
    const wasMuted = Boolean(prev?.selfMute || prev?.serverMute);
    const isMuted = next.selfMute || next.serverMute;
    this.states.set(userId, next);

    if (!this.bridge.isConnected) return;
    const mcName = this.linkStore.getMcName(userId);
    if (!mcName) return;
    if (!this.isPlayerOnline(mcName)) return;

    try {
      await this.bridge.syncDiscordMuteTag(mcName, isMuted);
      if (isMuted && !wasMuted) {
        await this.bridge.sendMuteActionbar(mcName, "🔇 MUTED");
      } else if (!isMuted && wasMuted) {
        await this.bridge.sendMuteActionbar(mcName, "🔊 UNMUTED");
      }
    } catch {
      // 次周期で再試行する
    }
  }

  async syncAllMuteTags(): Promise<void> {
    if (!this.bridge.isConnected) return;
    for (const [userId, state] of this.states.entries()) {
      const mcName = this.linkStore.getMcName(userId);
      if (!mcName || !this.isPlayerOnline(mcName)) continue;
      const isMuted = state.selfMute || state.serverMute;
      try {
        await this.bridge.syncDiscordMuteTag(mcName, isMuted);
      } catch {
        // 切断時はスキップ
      }
    }
  }

  private isPlayerOnline(mcName: string): boolean {
    const lower = mcName.toLowerCase();
    return this.bridge.latestPlayers.some((p) => p.name.toLowerCase() === lower);
  }

  private async resendMutedActionbars(): Promise<void> {
    if (!this.bridge.isConnected) return;
    for (const [userId, state] of this.states.entries()) {
      const mcName = this.linkStore.getMcName(userId);
      if (!mcName || !this.isPlayerOnline(mcName)) continue;
      const isMuted = state.selfMute || state.serverMute;
      try {
        await this.bridge.syncDiscordMuteTag(mcName, isMuted);
        if (isMuted) {
          await this.bridge.sendMuteActionbar(mcName, "🔇 MUTED");
        }
      } catch {
        // 切断時はスキップ
      }
    }
  }
}
