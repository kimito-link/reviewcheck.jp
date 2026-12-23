import { Redis } from "@upstash/redis";
import type { DiagnosisResult } from "@reviewcheck/core";
import {
  SHARE_TTL_SEC,
  buildStoredShare,
  parseStoredShare,
  shareKey,
  type PlaceShare,
  type StoredShare,
} from "./snapshot";
import { isShareId } from "./url";

/**
 * 共有結果の保存先は、診断カウンタと同じ Upstash Redis / Vercel KV。
 * 新しいサービスは足さない。
 *
 * - UPSTASH_REDIS_REST_URL または KV_REST_API_URL
 * - UPSTASH_REDIS_REST_TOKEN または KV_REST_API_TOKEN
 *
 * 未設定のときは短いURLを作らない。従来の /report/ URL がそのまま使える。
 * メモリには落とさない（別インスタンスで開けない短いURLを出さないため）。
 */

export interface ShareStore {
  get(id: string): Promise<StoredShare | null>;
  /** 同じIDが既にあれば上書きしない。TTL も延ばさない。 */
  putIfAbsent(record: StoredShare): Promise<void>;
}

interface RedisLike {
  get<T>(key: string): Promise<T | null>;
  set(
    key: string,
    value: unknown,
    opts: { nx: true; ex: number },
  ): Promise<unknown>;
}

export function shareStoreFromClient(redis: RedisLike): ShareStore {
  return new RedisShareStore(redis);
}

class RedisShareStore implements ShareStore {
  constructor(private readonly redis: RedisLike) {}

  async get(id: string): Promise<StoredShare | null> {
    const raw = await this.redis.get<unknown>(shareKey(id));
    return parseStoredShare(raw);
  }

  async putIfAbsent(record: StoredShare): Promise<void> {
    await this.redis.set(shareKey(record.id), record, {
      nx: true,
      ex: SHARE_TTL_SEC,
    });
  }
}

export class MemoryShareStore implements ShareStore {
  private readonly rows = new Map<string, { record: StoredShare; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async get(id: string): Promise<StoredShare | null> {
    const row = this.rows.get(id);
    if (!row) return null;
    if (row.expiresAt <= this.now()) {
      this.rows.delete(id);
      return null;
    }
    return row.record;
  }

  async putIfAbsent(record: StoredShare): Promise<void> {
    const existing = await this.get(record.id);
    if (existing) return;
    this.rows.set(record.id, {
      record,
      expiresAt: this.now() + SHARE_TTL_SEC * 1000,
    });
  }
}

let override: ShareStore | null | undefined;

export function setShareStoreForTests(store: ShareStore | null): void {
  override = store;
}

export function resetShareStoreForTests(): void {
  override = undefined;
}

export function getShareStore(): ShareStore | null {
  if (override !== undefined) return override;
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url?.trim() || !token?.trim()) return null;
  return shareStoreFromClient(new Redis({ url: url.trim(), token: token.trim() }));
}

export async function saveShareResult(
  result: DiagnosisResult,
): Promise<{ id: string } | null> {
  const store = getShareStore();
  if (!store) return null;
  const record = buildStoredShare(result, new Date().toISOString());
  if (!record) return null;
  try {
    await withTimeout(store.putIfAbsent(record), 1500);
    return { id: record.id };
  } catch {
    return null;
  }
}

/**
 * full = 手入力・デモの結果（中身ごと）。
 * place = Googleマップの店。中身は無いので、開いたときに Place ID で取り直す。
 */
export type LoadedShare =
  | { ok: true; kind: "full"; result: DiagnosisResult }
  | { ok: true; kind: "place"; place: PlaceShare }
  | { ok: false; reason: "invalid" | "missing" | "unavailable" };

export async function loadShareResult(id: string): Promise<LoadedShare> {
  if (!isShareId(id)) return { ok: false, reason: "invalid" };
  const store = getShareStore();
  if (!store) return { ok: false, reason: "unavailable" };
  try {
    const found = await withTimeout(store.get(id), 2500);
    if (!found) return { ok: false, reason: "missing" };
    if (found.v === 2) {
      const { v: _v, id: _id, savedAt: _savedAt, ...place } = found;
      return { ok: true, kind: "place", place };
    }
    return { ok: true, kind: "full", result: found.result };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
