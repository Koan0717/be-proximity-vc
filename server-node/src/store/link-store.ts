import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export class LinkStore {
  private readonly filePath: string;
  private readonly discordToMc = new Map<string, string>();
  private readonly mcLowerToDiscord = new Map<string, string>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "links.json");
  }

  async load(): Promise<void> {
    this.discordToMc.clear();
    this.mcLowerToDiscord.clear();
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [discordId, mcName] of Object.entries(parsed)) {
        if (typeof mcName !== "string" || !mcName.trim()) continue;
        this.applyLink(discordId.trim(), mcName.trim());
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }
  }

  async save(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const data: Record<string, string> = {};
    for (const [discordId, mcName] of this.discordToMc.entries()) {
      data[discordId] = mcName;
    }
    await writeFile(this.filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  }

  private applyLink(discordUserId: string, mcName: string): void {
    const cleanId = discordUserId.trim();
    const cleanName = mcName.trim();
    if (!cleanId || !cleanName) return;

    const lower = cleanName.toLowerCase();
    // 同じマイクラ名が別Discordアカウントに紐付いていたら外す
    const existingOwner = this.mcLowerToDiscord.get(lower);
    if (existingOwner && existingOwner !== cleanId) {
      this.discordToMc.delete(existingOwner);
    }

    // 同じDiscordアカウントの旧マイクラ名を逆引きから外す
    const prevName = this.discordToMc.get(cleanId);
    if (prevName) {
      this.mcLowerToDiscord.delete(prevName.toLowerCase());
    }

    this.discordToMc.set(cleanId, cleanName);
    this.mcLowerToDiscord.set(lower, cleanId);
  }

  async setLink(discordUserId: string, mcName: string): Promise<void> {
    this.applyLink(discordUserId, mcName);
    await this.save();
  }

  async unlink(discordUserId: string): Promise<boolean> {
    const cleanId = discordUserId.trim();
    const prevName = this.discordToMc.get(cleanId);
    if (!prevName) return false;
    this.discordToMc.delete(cleanId);
    this.mcLowerToDiscord.delete(prevName.toLowerCase());
    await this.save();
    return true;
  }

  getMcName(discordUserId: string): string | undefined {
    return this.discordToMc.get(discordUserId);
  }

  getDiscordUserId(mcName: string): string | undefined {
    return this.mcLowerToDiscord.get(mcName.trim().toLowerCase());
  }

  getLinkMap(): ReadonlyMap<string, string> {
    return this.discordToMc;
  }

  getAllLinks(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [discordId, mcName] of this.discordToMc.entries()) {
      out[discordId] = mcName;
    }
    return out;
  }
}
