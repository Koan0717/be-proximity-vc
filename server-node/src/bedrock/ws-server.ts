import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { type DummySpeakerState, type PlayerState, makePairKey } from "../types.js";
import {
  type BedrockCommandResponse,
  DUMMY_NAME,
  type ProximityTextSyncPayload,
  buildActionbarCommand,
  buildCaveCommands,
  buildClearDummyCommands,
  buildDiscordMuteTagCommand,
  buildLineOfSightCommands,
  buildProximityTextConfigCommand,
  buildQueryDummyCommands,
  buildQueryTargetForPlayerCommand,
  buildSpawnDummyCommands,
  buildUnderwaterCommands,
  createCommandRequest,
  parseListPlayers,
  parseProximityTextPayloads,
  parseQueryTargetDetails,
} from "./protocol.js";

interface PendingCommand {
  requestId: string;
  commandLine: string;
  resolve: (body: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export function parseScoreboardList(statusMessage: string): {
  micPct: number | null;
  targetVolumes: Map<number, number>;
} {
  let micPct: number | null = null;
  const targetVolumes = new Map<number, number>();
  const re = /\b(pvc_mic|pvc_v_(\d+))\s*:\s*(-?\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(statusMessage)) !== null) {
    const key = match[1];
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    if (key === "pvc_mic") {
      micPct = value;
    } else {
      const slot = Number(match[2]);
      if (Number.isInteger(slot) && slot >= 0) {
        targetVolumes.set(slot, value);
      }
    }
  }
  return { micPct, targetVolumes };
}

export interface BedrockWsBridgeOptions {
  host: string;
  port: number;
  positionPollMs?: number;
  underwaterPollMs?: number;
  cavePollMs?: number;
  wallOcclusionPollMs?: number;
  isWallOcclusionEnabled?: () => boolean;
  getMaxDistance?: () => number;
  getProximityTextConfig?: () => ProximityTextSyncPayload;
  commandTimeoutMs?: number;
  probeDelayMs?: number;
  debug?: boolean;
}

export interface ConnectedInfo {
  remoteAddress: string;
  subprotocol: string;
}

export interface DisconnectedInfo {
  code: number;
  reason: string;
  lastSentCommand: string | null;
}

export class BedrockWsBridge extends EventEmitter {
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private readonly pending = new Map<string, PendingCommand>();
  private readonly queue: Array<() => void> = [];
  private inFlight = false;
  private lastSentCommand: string | null = null;

  private readonly uniqueIdToName = new Map<string, string>();
  private underwaterUniqueIds = new Set<string>();
  private caveUniqueIds = new Set<string>();
  private occludedPairs = new Set<string>();
  private softOccludedPairs = new Set<string>();
  private mcMutedUniqueIds = new Set<string>();
  private micVolumes = new Map<string, number>();
  private listenerVolumes = new Map<string, Map<string, number>>();
  private lastScorePollAt = 0;
  private bpActive = false;
  private lastSlotToUid = new Map<number, string>();
  private lastProximityTextSeq = 0;
  private players: PlayerState[] = [];
  private dummy: DummySpeakerState | null = null;

  private probeTimer: NodeJS.Timeout | null = null;
  private positionTimer: NodeJS.Timeout | null = null;
  private underwaterTimer: NodeJS.Timeout | null = null;
  private caveTimer: NodeJS.Timeout | null = null;
  private wallOcclusionTimer: NodeJS.Timeout | null = null;
  private positionBusy = false;
  private underwaterBusy = false;
  private caveBusy = false;
  private wallOcclusionBusy = false;
  private resolveBusy = false;
  private lastResolveAttemptAt = 0;

  private readonly host: string;
  private readonly port: number;
  private readonly positionPollMs: number;
  private readonly underwaterPollMs: number;
  private readonly cavePollMs: number;
  private readonly wallOcclusionPollMs: number;
  private readonly isWallOcclusionEnabled: () => boolean;
  private readonly getMaxDistance: () => number;
  private readonly getProximityTextConfig?: () => ProximityTextSyncPayload;
  private readonly commandTimeoutMs: number;
  private readonly probeDelayMs: number;
  private readonly debug: boolean;

  constructor(options: BedrockWsBridgeOptions) {
    super();
    this.host = options.host;
    this.port = options.port;
    this.positionPollMs = options.positionPollMs ?? 250;
    this.underwaterPollMs = options.underwaterPollMs ?? 500;
    this.cavePollMs = options.cavePollMs ?? 1000;
    this.wallOcclusionPollMs = options.wallOcclusionPollMs ?? 500;
    this.isWallOcclusionEnabled = options.isWallOcclusionEnabled ?? (() => true);
    this.getMaxDistance = options.getMaxDistance ?? (() => 24);
    this.getProximityTextConfig = options.getProximityTextConfig;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 2000;
    this.probeDelayMs = options.probeDelayMs ?? 800;
    this.debug = options.debug ?? false;
  }

  get isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  get latestPlayers(): PlayerState[] {
    return this.players;
  }

  get latestDummy(): DummySpeakerState | null {
    return this.dummy;
  }

  get latestOccludedPairs(): ReadonlySet<string> {
    return this.occludedPairs;
  }

  get latestSoftOccludedPairs(): ReadonlySet<string> {
    return this.softOccludedPairs;
  }

  get latestMcMutedUniqueIds(): ReadonlySet<string> {
    return this.mcMutedUniqueIds;
  }

  get latestMicVolumes(): ReadonlyMap<string, number> {
    return this.micVolumes;
  }

  get latestListenerVolumes(): ReadonlyMap<string, ReadonlyMap<string, number>> {
    return this.listenerVolumes;
  }

  async start(): Promise<void> {
    if (this.wss) return;
    await new Promise<void>((resolve, reject) => {
      const wss = new WebSocketServer({
        host: this.host,
        port: this.port,
        perMessageDeflate: false,
      });
      wss.once("listening", () => {
        this.wss = wss;
        resolve();
      });
      wss.once("error", reject);
      wss.on("connection", (ws, req) => this.handleConnection(ws, req));
    });
  }

  async stop(): Promise<void> {
    this.stopPollingTimers();
    this.rejectAllPending(new Error("Bridge stopped"));
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    if (this.wss) {
      const wss = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }

  private startPollingTimers(): void {
    this.stopPollingTimers();
    this.positionTimer = setInterval(() => {
      void this.pollPositions();
    }, this.positionPollMs);
    this.underwaterTimer = setInterval(() => {
      void this.pollUnderwater();
    }, this.underwaterPollMs);
    this.caveTimer = setInterval(() => {
      void this.pollCaves();
    }, this.cavePollMs);
    this.wallOcclusionTimer = setInterval(() => {
      void this.pollWallOcclusion();
    }, this.wallOcclusionPollMs);
  }

  private stopPollingTimers(): void {
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.positionTimer) {
      clearInterval(this.positionTimer);
      this.positionTimer = null;
    }
    if (this.underwaterTimer) {
      clearInterval(this.underwaterTimer);
      this.underwaterTimer = null;
    }
    if (this.caveTimer) {
      clearInterval(this.caveTimer);
      this.caveTimer = null;
    }
    if (this.wallOcclusionTimer) {
      clearInterval(this.wallOcclusionTimer);
      this.wallOcclusionTimer = null;
    }
  }

  sendCommand(commandLine: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const run = () => {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
          this.inFlight = false;
          reject(new Error("Minecraft host is not connected"));
          this.pumpQueue();
          return;
        }

        const payload = createCommandRequest(commandLine);
        const requestId = payload.header.requestId;
        const timer = setTimeout(() => {
          const entry = this.pending.get(requestId);
          if (!entry) return;
          this.pending.delete(requestId);
          this.inFlight = false;
          entry.reject(new Error(`Command timeout: ${commandLine}`));
          this.pumpQueue();
        }, this.commandTimeoutMs);

        this.pending.set(requestId, {
          requestId,
          commandLine,
          resolve: (body) => {
            clearTimeout(timer);
            this.inFlight = false;
            resolve(body);
            this.pumpQueue();
          },
          reject: (err) => {
            clearTimeout(timer);
            this.inFlight = false;
            reject(err);
            this.pumpQueue();
          },
          timer,
        });

        this.inFlight = true;
        this.lastSentCommand = commandLine;
        const raw = JSON.stringify(payload);
        if (this.debug) {
          this.emit("debug", `SEND: ${raw}`);
        }
        this.socket.send(raw, (err) => {
          if (!err) return;
          const entry = this.pending.get(requestId);
          if (!entry) return;
          this.pending.delete(requestId);
          entry.reject(err);
        });
      };

      this.queue.push(run);
      this.pumpQueue();
    });
  }

  async sendMuteActionbar(playerName: string, text: string): Promise<void> {
    if (!this.isConnected) return;
    await this.sendCommand(buildActionbarCommand(playerName, text));
  }

  async spawnDebugDummy(playerName: string): Promise<void> {
    if (!this.isConnected) {
      throw new Error("マイクラワールドが接続されていません。");
    }
    for (const cmd of buildSpawnDummyCommands(playerName)) {
      await this.sendCommand(cmd);
    }
    await this.pollPositions();
  }

  async clearDebugDummy(): Promise<void> {
    if (!this.isConnected) {
      this.dummy = null;
      return;
    }
    for (const cmd of buildClearDummyCommands()) {
      await this.sendCommand(cmd);
    }
    this.dummy = null;
  }

  private pumpQueue(): void {
    if (this.inFlight) return;
    const next = this.queue.shift();
    if (next) next();
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    if (this.socket && this.socket !== ws) {
      this.stopPollingTimers();
      this.socket.close();
      this.rejectAllPending(new Error("Replaced by a new host connection"));
    }
    this.stopPollingTimers();
    this.socket = ws;
    this.lastSentCommand = null;
    this.uniqueIdToName.clear();
    this.underwaterUniqueIds.clear();
    this.caveUniqueIds.clear();
    this.occludedPairs.clear();
    this.softOccludedPairs.clear();
    this.mcMutedUniqueIds.clear();
    this.micVolumes.clear();
    this.listenerVolumes.clear();
    this.lastScorePollAt = 0;
    this.players = [];
    this.dummy = null;

    const remoteAddress = req.socket.remoteAddress ?? "unknown";
    const subprotocolHeader = req.headers["sec-websocket-protocol"];
    const subprotocol = Array.isArray(subprotocolHeader)
      ? subprotocolHeader.join(", ")
      : (subprotocolHeader ?? "");

    const info: ConnectedInfo = { remoteAddress, subprotocol };
    this.emit("connected", info);

    if (subprotocol.includes("com.microsoft.minecraft.wsencrypt")) {
      this.emit(
        "warning",
        "マイクラ側で「暗号化された WebSocket を要求する」が ON になっています。設定 → 一般 → プロフィール から OFF にしてください。",
      );
    }

    // 接続直後のコマンド連打で切断されないよう、少し待ってから無害な list で疎通確認する
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (this.socket !== ws || !this.isConnected) return;
      void this.runInitialProbe(ws);
    }, this.probeDelayMs);

    ws.on("message", (data) => {
      const text = data.toString("utf8");
      if (this.debug) {
        this.emit("debug", `RECV: ${text}`);
      }
      let parsed: BedrockCommandResponse;
      try {
        parsed = JSON.parse(text) as BedrockCommandResponse;
      } catch {
        this.emit("debug", `RECV(非JSON): ${text.slice(0, 120)}`);
        return;
      }
      if (parsed.header?.messagePurpose !== "commandResponse") return;
      const requestId = parsed.header.requestId;
      if (!requestId) return;
      const pending = this.pending.get(requestId);
      if (!pending) return;
      this.pending.delete(requestId);

      const body = parsed.body ?? {};
      const statusCode = typeof body.statusCode === "number" ? body.statusCode : 0;
      const isExpectedEmptySelector =
        pending.commandLine.startsWith("testfor ") ||
        pending.commandLine.startsWith("tag @a remove ") ||
        (pending.commandLine.startsWith("tag ") &&
          pending.commandLine.includes(" remove ")) ||
        pending.commandLine.startsWith("tag @e[type=armor_stand") ||
        pending.commandLine.startsWith("kill @e[type=armor_stand") ||
        pending.commandLine.startsWith("querytarget @a[tag=") ||
        pending.commandLine.startsWith("querytarget @e[type=armor_stand") ||
        pending.commandLine === "scoreboard players list" ||
        pending.commandLine.startsWith("scoreboard players list ") ||
        (pending.commandLine.startsWith("execute ") &&
          (pending.commandLine.includes(" if block ") ||
            pending.commandLine.includes(" unless block ")));
      if (statusCode !== 0 && !isExpectedEmptySelector) {
        const msg =
          typeof body.statusMessage === "string" ? body.statusMessage : "";
        this.emit(
          "debug",
          `CMD_STATUS(${statusCode}): "${pending.commandLine}" ${msg}`,
        );
      }

      pending.resolve(body);
    });

    ws.on("close", (code, reasonBuf) => {
      if (this.socket !== ws) return;
      this.stopPollingTimers();
      this.socket = null;
      this.rejectAllPending(new Error("Minecraft host disconnected"));
      const disconnectInfo: DisconnectedInfo = {
        code,
        reason: reasonBuf.toString("utf8"),
        lastSentCommand: this.lastSentCommand,
      };
      this.emit("disconnected", disconnectInfo);
    });

    ws.on("error", (err) => {
      this.emit("wsError", err.message);
    });
  }

  private async runInitialProbe(ws: WebSocket): Promise<void> {
    try {
      const body = await this.sendCommand("list");
      if (this.socket !== ws || !this.isConnected) return;
      const names = parseListPlayers(body);
      this.lastProximityTextSeq = 0;
      this.emit("probe", { ok: true, players: names, body });
      if (this.getProximityTextConfig) {
        void this.syncProximityTextConfig(this.getProximityTextConfig());
      }
      this.startPollingTimers();
    } catch (err) {
      if (this.socket !== ws) return;
      this.emit("probe", {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private rejectAllPending(err: Error): void {
    while (this.queue.length > 0) {
      this.queue.shift();
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
    this.inFlight = false;
  }

  private async pollPositions(): Promise<void> {
    if (!this.isConnected || this.positionBusy) return;
    this.positionBusy = true;
    try {
      const body = await this.sendCommand("querytarget @a");
      const entries = parseQueryTargetDetails(body.details);
      const now = Date.now();

      const hasUnknown = entries.some((e) => !this.uniqueIdToName.has(e.uniqueId));
      if (hasUnknown && !this.resolveBusy && now - this.lastResolveAttemptAt > 1500) {
        this.lastResolveAttemptAt = now;
        void this.resolvePlayerNames();
      }

      const nextPlayers: PlayerState[] = entries.map((entry) => {
        const name = this.uniqueIdToName.get(entry.uniqueId) ?? `uid:${entry.uniqueId}`;
        return {
          uniqueId: entry.uniqueId,
          name,
          position: entry.position,
          yRot: entry.yRot,
          dimension: entry.dimension,
          isUnderwater: this.underwaterUniqueIds.has(entry.uniqueId),
          inCave: this.caveUniqueIds.has(entry.uniqueId),
          updatedAt: now,
        };
      });

      this.players = nextPlayers;

      // 名札 VC_TEST またはタグ be_pvc_dummy の防具立てを自動検出
      const dummyCmds = buildQueryDummyCommands();
      await this.sendCommand(dummyCmds[0]);
      const dummyBody = await this.sendCommand(dummyCmds[1]);
      const dummyEntries = parseQueryTargetDetails(dummyBody.details);
      if (dummyEntries.length > 0) {
        const first = dummyEntries[0];
        this.dummy = {
          uniqueId: first.uniqueId,
          name: DUMMY_NAME,
          position: first.position,
          dimension: first.dimension,
          isUnderwater: this.underwaterUniqueIds.has(first.uniqueId),
          inCave: this.caveUniqueIds.has(first.uniqueId),
          updatedAt: now,
        };
      } else {
        this.dummy = null;
      }

      this.emit("players", nextPlayers);
    } catch {
      // 切断・タイムアウト時は次周期で再試行
    } finally {
      this.positionBusy = false;
    }
  }

  private async resolvePlayerNames(): Promise<void> {
    if (!this.isConnected || this.resolveBusy) return;
    this.resolveBusy = true;
    try {
      const listBody = await this.sendCommand("list");
      const names = parseListPlayers(listBody);
      for (const name of names) {
        const body = await this.sendCommand(buildQueryTargetForPlayerCommand(name));
        const entries = parseQueryTargetDetails(body.details);
        if (entries.length === 1) {
          this.uniqueIdToName.set(entries[0].uniqueId, name);
        }
      }
    } catch {
      // 次回の未知 uniqueId 検知時に再試行
    } finally {
      this.resolveBusy = false;
    }
  }

  private async pollUnderwater(): Promise<void> {
    if (!this.isConnected || this.underwaterBusy) return;
    this.underwaterBusy = true;
    try {
      const commands = buildUnderwaterCommands();
      const nextUw = new Set<string>();
      for (let i = 0; i < commands.length; i++) {
        const body = await this.sendCommand(commands[i]);
        if (i >= commands.length - 2) {
          for (const e of parseQueryTargetDetails(body.details)) {
            nextUw.add(e.uniqueId);
          }
        }
      }
      this.underwaterUniqueIds = nextUw;
    } catch {
      // 切断・タイムアウト時は次周期で再試行
    } finally {
      this.underwaterBusy = false;
    }
  }

  private async pollCaves(): Promise<void> {
    if (!this.isConnected || this.caveBusy) return;
    this.caveBusy = true;
    try {
      // Behavior Pack 有効時は高精度な天然洞窟判定タグ (pvc_cave) を優先使用
      let useBpCave = this.bpActive;
      if (!useBpCave) {
        const bpBody = await this.sendCommand("querytarget @a[tag=pvc_bp_active]");
        useBpCave = parseQueryTargetDetails(bpBody.details).length > 0;
        this.bpActive = useBpCave;
      }

      if (useBpCave) {
        const nextCaves = new Set<string>();
        const cavePlayersBody = await this.sendCommand("querytarget @a[tag=pvc_cave]");
        for (const e of parseQueryTargetDetails(cavePlayersBody.details)) {
          nextCaves.add(e.uniqueId);
        }
        if (this.dummy) {
          const caveDummyBody = await this.sendCommand(
            `querytarget @e[type=armor_stand,tag=be_pvc_dummy,tag=pvc_cave]`,
          );
          for (const e of parseQueryTargetDetails(caveDummyBody.details)) {
            nextCaves.add(e.uniqueId);
          }
        }
        this.caveUniqueIds = nextCaves;
        return;
      }

      const commands = buildCaveCommands();
      const len = commands.length;
      const results: Record<string, unknown>[] = [];
      for (const cmd of commands) {
        results.push(await this.sendCommand(cmd));
      }

      const roofPlayers = parseQueryTargetDetails(results[len - 4]?.details);
      const enclosedPlayers = parseQueryTargetDetails(results[len - 3]?.details);
      const roofDummies = parseQueryTargetDetails(results[len - 2]?.details);
      const enclosedDummies = parseQueryTargetDetails(results[len - 1]?.details);

      const nextCaves = new Set<string>();
      for (const e of enclosedPlayers) nextCaves.add(e.uniqueId);
      for (const e of enclosedDummies) nextCaves.add(e.uniqueId);
      // 天然岩の厚みある天井あり + 地下深部 (y < 48) またはネザー (dimension === 1) は洞窟扱い
      for (const e of [...roofPlayers, ...roofDummies]) {
        if (e.dimension === 1 || (e.dimension === 0 && e.position.y < 48)) {
          nextCaves.add(e.uniqueId);
        }
      }
      this.caveUniqueIds = nextCaves;
    } catch {
      // 切断・タイムアウト時は次周期で再試行
    } finally {
      this.caveBusy = false;
    }
  }

  private async pollWallOcclusionFromBehaviorPack(): Promise<{
    hard: Set<string>;
    soft: Set<string>;
  } | null> {
    const bpPlayersBody = await this.sendCommand("querytarget @a[tag=pvc_bp_active]");
    const bpPlayers = parseQueryTargetDetails(bpPlayersBody.details);
    if (bpPlayers.length === 0) {
      this.bpActive = false;
      await this.pollInGameControls(this.lastSlotToUid);
      return null;
    }
    this.bpActive = true;

    const slotToUid = new Map<number, string>();
    const maxSlot = Math.max(bpPlayers.length + (this.dummy ? 1 : 0), 8);
    for (let slot = 0; slot < maxSlot; slot++) {
      const pBody = await this.sendCommand(`querytarget @a[tag=pvc_slot_${slot}]`);
      for (const e of parseQueryTargetDetails(pBody.details)) {
        slotToUid.set(slot, e.uniqueId);
      }
      if (this.dummy) {
        const dBody = await this.sendCommand(
          `querytarget @e[type=armor_stand,tag=be_pvc_dummy,tag=pvc_slot_${slot}]`,
        );
        for (const e of parseQueryTargetDetails(dBody.details)) {
          slotToUid.set(slot, e.uniqueId);
        }
      }
      if (slotToUid.size >= bpPlayers.length + (this.dummy ? 1 : 0)) break;
    }

    const hard = new Set<string>();
    const soft = new Set<string>();
    for (const [slot, uidA] of slotToUid.entries()) {
      const blkPlayers = await this.sendCommand(`querytarget @a[tag=pvc_blk_${slot}]`);
      for (const e of parseQueryTargetDetails(blkPlayers.details)) {
        if (e.uniqueId !== uidA) {
          hard.add(makePairKey(uidA, e.uniqueId));
        }
      }
      const softPlayers = await this.sendCommand(`querytarget @a[tag=pvc_soft_${slot}]`);
      for (const e of parseQueryTargetDetails(softPlayers.details)) {
        if (e.uniqueId !== uidA) {
          soft.add(makePairKey(uidA, e.uniqueId));
        }
      }
      if (this.dummy) {
        const blkDummy = await this.sendCommand(
          `querytarget @e[type=armor_stand,tag=be_pvc_dummy,tag=pvc_blk_${slot}]`,
        );
        for (const e of parseQueryTargetDetails(blkDummy.details)) {
          if (e.uniqueId !== uidA) {
            hard.add(makePairKey(uidA, e.uniqueId));
          }
        }
        const softDummy = await this.sendCommand(
          `querytarget @e[type=armor_stand,tag=be_pvc_dummy,tag=pvc_soft_${slot}]`,
        );
        for (const e of parseQueryTargetDetails(softDummy.details)) {
          if (e.uniqueId !== uidA) {
            soft.add(makePairKey(uidA, e.uniqueId));
          }
        }
      }
    }
    this.lastSlotToUid = slotToUid;
    await this.pollInGameControls(slotToUid);
    return { hard, soft };
  }

  private async pollInGameControls(slotToUid: ReadonlyMap<number, string>): Promise<void> {
    // マイクラ内のミュート状態（pvc_muted タグ）
    const mutedBody = await this.sendCommand("querytarget @a[tag=pvc_muted]");
    const nextMuted = new Set<string>();
    for (const e of parseQueryTargetDetails(mutedBody.details)) {
      nextMuted.add(e.uniqueId);
    }
    this.mcMutedUniqueIds = nextMuted;

    // 音量スコアボードは約 1 秒間隔で更新
    const now = Date.now();
    if (now - this.lastScorePollAt < 900) return;
    this.lastScorePollAt = now;

    const nextMic = new Map<string, number>();
    const nextListener = new Map<string, Map<string, number>>();
    for (const player of this.players) {
      if (!player.name || player.name.startsWith("uid:")) continue;
      const escaped = player.name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const body = await this.sendCommand(`scoreboard players list "${escaped}"`);
      const statusMsg = typeof body.statusMessage === "string" ? body.statusMessage : "";
      if (!statusMsg) continue;

      const parsed = parseScoreboardList(statusMsg);
      if (parsed.micPct !== null) {
        nextMic.set(player.uniqueId, Math.max(0, Math.min(2, parsed.micPct / 100)));
      }
      if (parsed.targetVolumes.size > 0) {
        const perSpeaker = new Map<string, number>();
        for (const [slot, pct] of parsed.targetVolumes.entries()) {
          const speakerUid = slotToUid.get(slot);
          if (!speakerUid || speakerUid === player.uniqueId) continue;
          perSpeaker.set(speakerUid, Math.max(0, Math.min(2, pct / 100)));
        }
        if (perSpeaker.size > 0) {
          nextListener.set(player.uniqueId, perSpeaker);
        }
      }
    }
    this.micVolumes = nextMic;
    this.listenerVolumes = nextListener;
    await this.pollProximityTextOutbox();
  }

  async syncDiscordMuteTag(playerName: string, muted: boolean): Promise<void> {
    if (!this.isConnected) return;
    await this.sendCommand(buildDiscordMuteTagCommand(playerName, muted));
  }

  async syncProximityTextConfig(cfg?: ProximityTextSyncPayload): Promise<void> {
    if (!this.isConnected) return;
    const payload = cfg ?? this.getProximityTextConfig?.();
    if (!payload) return;
    try {
      await this.sendCommand(buildProximityTextConfigCommand(payload));
    } catch {
      // 次回の設定更新または再接続時に同期
    }
  }

  private async pollProximityTextOutbox(): Promise<void> {
    if (!this.isConnected) return;
    const cfg = this.getProximityTextConfig?.();
    if (!cfg?.forwardDiscord) return;
    try {
      const body = await this.sendCommand("scoreboard players list");
      const statusMsg =
        typeof body.statusMessage === "string" ? body.statusMessage : "";
      if (!statusMsg.includes("#pvc_tx_")) return;
      const items = parseProximityTextPayloads(statusMsg);
      for (const item of items) {
        if (item.seq > this.lastProximityTextSeq) {
          this.lastProximityTextSeq = item.seq;
          this.emit("proximityText", item);
        }
        try {
          await this.sendCommand(
            `scoreboard players reset "${item.rawToken}" pvc_ptx`,
          );
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // ignore polling error
    }
  }

  private async pollWallOcclusion(): Promise<void> {
    if (!this.isConnected || this.wallOcclusionBusy) return;
    if (!this.isWallOcclusionEnabled()) {
      this.occludedPairs.clear();
      this.softOccludedPairs.clear();
      this.wallOcclusionBusy = true;
      try {
        // 壁遮蔽 OFF 時もマイクラ内ミュート・音量スコアボードは常に同期する
        await this.pollInGameControls(this.lastSlotToUid);
      } catch {
        // 切断・タイムアウト時は次周期で再試行
      } finally {
        this.wallOcclusionBusy = false;
      }
      return;
    }

    this.wallOcclusionBusy = true;
    try {
      // Behavior Pack (Script API JS) が有効ならその高精度判定（回り込み含む3段階）を優先使用
      const bpOccluded = await this.pollWallOcclusionFromBehaviorPack();
      if (bpOccluded !== null) {
        this.occludedPairs = bpOccluded.hard;
        this.softOccludedPairs = bpOccluded.soft;
        return;
      }
      this.softOccludedPairs.clear();

      const targets: Array<{
        uniqueId: string;
        position: PlayerState["position"];
        dimension: number;
      }> = this.players.map((p) => ({
        uniqueId: p.uniqueId,
        position: p.position,
        dimension: p.dimension,
      }));
      if (this.dummy) {
        targets.push({
          uniqueId: this.dummy.uniqueId,
          position: this.dummy.position,
          dimension: this.dummy.dimension,
        });
      }
      if (targets.length < 2) {
        this.occludedPairs.clear();
        return;
      }

      const maxDist = this.getMaxDistance();
      const nextOccluded = new Set<string>();

      for (let i = 0; i < targets.length; i++) {
        const a = targets[i];
        for (let j = i + 1; j < targets.length; j++) {
          const b = targets[j];
          if (a.dimension !== b.dimension) continue;
          const dist = Math.hypot(
            a.position.x - b.position.x,
            a.position.y - b.position.y,
            a.position.z - b.position.z,
          );
          if (dist < 1 || dist > maxDist) continue;

          const commands = buildLineOfSightCommands(
            a.position,
            b.position,
            a.dimension,
          );
          if (commands.length === 0) continue;

          let blocked = false;
          for (const cmd of commands) {
            const body = await this.sendCommand(cmd);
            const statusCode =
              typeof body.statusCode === "number" ? body.statusCode : 0;
            if (statusCode !== 0) {
              blocked = true;
              break;
            }
          }
          if (blocked) {
            nextOccluded.add(makePairKey(a.uniqueId, b.uniqueId));
          }
        }
      }

      this.occludedPairs = nextOccluded;
    } catch {
      // 切断・タイムアウト時は次周期で再試行
    } finally {
      this.wallOcclusionBusy = false;
    }
  }
}
