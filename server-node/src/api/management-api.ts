import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import type { BridgeSnapshot, RuntimeConfig } from "../types.js";

export interface ManagementApiDeps {
  host: string;
  port: number;
  authToken: string;
  getSnapshot: () => BridgeSnapshot;
  updateConfig: (patch: Partial<RuntimeConfig>) => RuntimeConfig;
  setLink: (discordUserId: string, mcName: string) => Promise<void>;
  deleteLink: (discordUserId: string) => Promise<boolean>;
  spawnDummy?: (playerName?: string) => Promise<string>;
  clearDummy?: () => Promise<void>;
  requestShutdown?: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 64 * 1024) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function validateConfigPatch(
  body: Record<string, unknown>,
  current: RuntimeConfig,
): { ok: true; patch: Partial<RuntimeConfig> } | { ok: false; error: string } {
  const patch: Partial<RuntimeConfig> = {};

  const numField = (
    key:
      | "minDistance"
      | "maxDistance"
      | "panStrength"
      | "underwaterCutoffHz"
      | "underwaterQ"
      | "underwaterGainDb"
      | "underwaterHysteresisMs"
      | "gainSmoothMs"
      | "filterSmoothMs"
      | "caveReverbWet"
      | "wallOcclusionGain"
      | "wallMuffleCutoffHz"
      | "dummyEchoDelayMs"
      | "proximityTextMaxDistance",
    min: number,
    max: number,
  ): string | null => {
    if (!(key in body)) return null;
    const val = body[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return `${key} must be a finite number`;
    }
    if (val < min || val > max) {
      return `${key} must be between ${min} and ${max}`;
    }
    patch[key] = val;
    return null;
  };

  const boolField = (
    key:
      | "selfEchoDebug"
      | "forceCaveReverb"
      | "wallOcclusionEnabled"
      | "wallMuffleEnabled"
      | "dummySpeakerMode"
      | "proximityTextEnabled"
      | "proximityTextMuteOnly"
      | "proximityTextWallOcclusion"
      | "proximityTextShowDistance"
      | "proximityTextShowActionbar"
      | "proximityTextForwardDiscord",
  ): string | null => {
    if (!(key in body)) return null;
    if (typeof body[key] !== "boolean") {
      return `${key} must be a boolean`;
    }
    patch[key] = body[key] as boolean;
    return null;
  };

  const checks = [
    numField("minDistance", 0, 100),
    numField("maxDistance", 1, 200),
    numField("panStrength", 0, 1),
    numField("underwaterCutoffHz", 200, 4000),
    numField("underwaterQ", 0.3, 4.0),
    numField("underwaterGainDb", -6, 12),
    numField("underwaterHysteresisMs", 0, 1000),
    numField("gainSmoothMs", 1, 500),
    numField("filterSmoothMs", 1, 500),
    numField("caveReverbWet", 0, 0.8),
    numField("wallOcclusionGain", 0, 1),
    numField("wallMuffleCutoffHz", 200, 4000),
    numField("dummyEchoDelayMs", 40, 1000),
    numField("proximityTextMaxDistance", 3, 100),
    boolField("selfEchoDebug"),
    boolField("forceCaveReverb"),
    boolField("wallOcclusionEnabled"),
    boolField("wallMuffleEnabled"),
    boolField("dummySpeakerMode"),
    boolField("proximityTextEnabled"),
    boolField("proximityTextMuteOnly"),
    boolField("proximityTextWallOcclusion"),
    boolField("proximityTextShowDistance"),
    boolField("proximityTextShowActionbar"),
    boolField("proximityTextForwardDiscord"),
  ];
  for (const err of checks) {
    if (err) return { ok: false, error: err };
  }

  const nextMin = patch.minDistance ?? current.minDistance;
  const nextMax = patch.maxDistance ?? current.maxDistance;
  if (nextMax <= nextMin) {
    return { ok: false, error: "maxDistance must be greater than minDistance" };
  }

  return { ok: true, patch };
}

export class ManagementApiServer {
  private readonly deps: ManagementApiDeps;
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private boundPort = 0;

  constructor(deps: ManagementApiDeps) {
    this.deps = deps;
  }

  get port(): number {
    return this.boundPort;
  }

  private isAuthorized(req: IncomingMessage, url: URL): boolean {
    if (!this.deps.authToken) return true;
    const authHeader = req.headers.authorization;
    if (authHeader === `Bearer ${this.deps.authToken}`) return true;
    if (url.pathname === "/api/events") {
      const qToken = url.searchParams.get("token");
      if (qToken === this.deps.authToken) return true;
    }
    return false;
  }

  async start(): Promise<void> {
    if (this.server) return;
    const wss = new WebSocketServer({ noServer: true });
    this.wss = wss;

    const server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/api/events") {
        socket.destroy();
        return;
      }
      if (!this.isAuthorized(req, url)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
        ws.send(JSON.stringify(this.deps.getSnapshot()));
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.deps.port, this.deps.host, () => {
        const addr = server.address() as AddressInfo | null;
        this.boundPort = addr?.port ?? this.deps.port;
        this.server = server;
        resolve();
      });
    });

    this.broadcastTimer = setInterval(() => {
      if (!this.wss || this.wss.clients.size === 0) return;
      const payload = JSON.stringify(this.deps.getSnapshot());
      for (const client of this.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      }
    }, 500);
  }

  async stop(): Promise<void> {
    if (this.broadcastTimer) {
      clearInterval(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.wss) {
      for (const client of this.wss.clients) {
        client.close();
      }
      const wss = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
    if (this.server) {
      const server = this.server;
      this.server = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private async handleHttp(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, engine: "node" });
      return;
    }

    if (!this.isAuthorized(req, url)) {
      sendJson(res, 401, { error: "Unauthorized" });
      return;
    }

    if (method === "GET" && url.pathname === "/api/status") {
      sendJson(res, 200, this.deps.getSnapshot());
      return;
    }

    if (method === "PATCH" && url.pathname === "/api/config") {
      try {
        const body = await readJsonBody(req);
        const current = this.deps.getSnapshot().config;
        const result = validateConfigPatch(body, current);
        if (!result.ok) {
          sendJson(res, 400, { error: result.error });
          return;
        }
        const updated = this.deps.updateConfig(result.patch);
        sendJson(res, 200, { config: updated });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "Invalid JSON",
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/control/shutdown") {
      if (!this.deps.requestShutdown) {
        sendJson(res, 501, { error: "Shutdown not supported" });
        return;
      }
      sendJson(res, 200, { ok: true });
      const fn = this.deps.requestShutdown;
      setTimeout(() => {
        void fn();
      }, 50);
      return;
    }

    if (method === "POST" && url.pathname === "/api/debug/dummy/spawn") {
      if (!this.deps.spawnDummy) {
        sendJson(res, 501, { error: "Dummy spawn not supported" });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const requestedName =
          typeof body.playerName === "string" && body.playerName.trim()
            ? body.playerName.trim()
            : undefined;
        const playerName = await this.deps.spawnDummy(requestedName);
        sendJson(res, 200, { ok: true, playerName });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "Failed to spawn dummy",
        });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/api/debug/dummy/clear") {
      if (!this.deps.clearDummy) {
        sendJson(res, 501, { error: "Dummy clear not supported" });
        return;
      }
      try {
        await this.deps.clearDummy();
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "Failed to clear dummy",
        });
      }
      return;
    }

    if (url.pathname.startsWith("/api/links/")) {
      const discordUserId = decodeURIComponent(
        url.pathname.slice("/api/links/".length),
      ).trim();
      if (!discordUserId) {
        sendJson(res, 400, { error: "discordUserId is required" });
        return;
      }

      if (method === "PUT") {
        try {
          const body = await readJsonBody(req);
          const mcName =
            typeof body.mcName === "string" ? body.mcName.trim() : "";
          if (!mcName) {
            sendJson(res, 400, { error: "mcName is required" });
            return;
          }
          await this.deps.setLink(discordUserId, mcName);
          sendJson(res, 200, {
            discordUserId,
            mcName,
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Invalid JSON",
          });
        }
        return;
      }

      if (method === "DELETE") {
        const removed = await this.deps.deleteLink(discordUserId);
        sendJson(res, 200, { removed, discordUserId });
        return;
      }
    }

    sendJson(res, 404, { error: "Not found" });
  }
}
