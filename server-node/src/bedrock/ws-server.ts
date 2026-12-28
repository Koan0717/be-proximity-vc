import { EventEmitter } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import type { PlayerState } from "../types.js";
import {
  type BedrockCommandResponse,
  buildActionbarCommand,
  buildQueryTargetForPlayerCommand,
  buildUnderwaterCommands,
  createCommandRequest,
  parseListPlayers,
  parseQueryTargetDetails,
  parseTestforVictims,
} from "./protocol.js";

interface PendingCommand {
  requestId: string;
  commandLine: string;
  resolve: (body: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface BedrockWsBridgeOptions {
  host: string;
  port: number;
  positionPollMs?: number;
  underwaterPollMs?: number;
  commandTimeoutMs?: number;
}

export class BedrockWsBridge extends EventEmitter {
  private wss: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private readonly pending = new Map<string, PendingCommand>();
  private readonly queue: Array<() => void> = [];
  private inFlight = false;

  private readonly uniqueIdToName = new Map<string, string>();
  private underwaterNames = new Set<string>();
  private players: PlayerState[] = [];

  private positionTimer: NodeJS.Timeout | null = null;
  private underwaterTimer: NodeJS.Timeout | null = null;
  private positionBusy = false;
  private underwaterBusy = false;
  private resolveBusy = false;
  private lastResolveAttemptAt = 0;

  private readonly host: string;
  private readonly port: number;
  private readonly positionPollMs: number;
  private readonly underwaterPollMs: number;
  private readonly commandTimeoutMs: number;

  constructor(options: BedrockWsBridgeOptions) {
    super();
    this.host = options.host;
    this.port = options.port;
    this.positionPollMs = options.positionPollMs ?? 150;
    this.underwaterPollMs = options.underwaterPollMs ?? 300;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 2000;
  }

  get isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  get latestPlayers(): PlayerState[] {
    return this.players;
  }

  async start(): Promise<void> {
    if (this.wss) return;
    await new Promise<void>((resolve, reject) => {
      const wss = new WebSocketServer({ host: this.host, port: this.port });
      wss.once("listening", () => {
        this.wss = wss;
        resolve();
      });
      wss.once("error", reject);
      wss.on("connection", (ws) => this.handleConnection(ws));
    });

    this.positionTimer = setInterval(() => {
      void this.pollPositions();
    }, this.positionPollMs);
    this.underwaterTimer = setInterval(() => {
      void this.pollUnderwater();
    }, this.underwaterPollMs);
  }

  async stop(): Promise<void> {
    if (this.positionTimer) {
      clearInterval(this.positionTimer);
      this.positionTimer = null;
    }
    if (this.underwaterTimer) {
      clearInterval(this.underwaterTimer);
      this.underwaterTimer = null;
    }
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
        this.socket.send(JSON.stringify(payload), (err) => {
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

  private pumpQueue(): void {
    if (this.inFlight) return;
    const next = this.queue.shift();
    if (next) next();
  }

  private handleConnection(ws: WebSocket): void {
    if (this.socket && this.socket !== ws) {
      this.socket.close();
      this.rejectAllPending(new Error("Replaced by a new host connection"));
    }
    this.socket = ws;
    this.uniqueIdToName.clear();
    this.underwaterNames.clear();
    this.players = [];
    this.emit("connected");

    ws.on("message", (data) => {
      let parsed: BedrockCommandResponse;
      try {
        parsed = JSON.parse(data.toString("utf8")) as BedrockCommandResponse;
      } catch {
        return;
      }
      if (parsed.header?.messagePurpose !== "commandResponse") return;
      const requestId = parsed.header.requestId;
      if (!requestId) return;
      const pending = this.pending.get(requestId);
      if (!pending) return;
      this.pending.delete(requestId);
      pending.resolve(parsed.body ?? {});
    });

    ws.on("close", () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.rejectAllPending(new Error("Minecraft host disconnected"));
      this.emit("disconnected");
    });

    ws.on("error", () => {
      // close イベント側で後始末する
    });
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
          isUnderwater: this.underwaterNames.has(name),
          updatedAt: now,
        };
      });

      this.players = nextPlayers;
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
      let lastBody: Record<string, unknown> = {};
      for (const cmd of commands) {
        lastBody = await this.sendCommand(cmd);
      }
      this.underwaterNames = new Set(parseTestforVictims(lastBody));
    } catch {
      // 切断・タイムアウト時は次周期で再試行
    } finally {
      this.underwaterBusy = false;
    }
  }
}
