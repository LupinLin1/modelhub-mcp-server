import { TtlCache } from "./cache.js";
import {
  DEFAULT_BASE_URL,
  DEFAULT_CACHE_TTL_MS,
  normalizeBaseUrl,
} from "./config.js";
import {
  ModelsCatalogResponseSchema,
  PricingResponseSchema,
  type ModelsCatalogResponse,
  type PricingResponse,
} from "./schemas.js";

export type FetchLike = typeof fetch;

export interface ModelHubClientOptions {
  readonly apiKey?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
}

export class MissingApiKeyError extends Error {
  constructor(operation: string) {
    super(`MODELHUB_API_KEY is required to run ${operation}.`);
    this.name = "MissingApiKeyError";
  }
}

export class ModelHubApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly errorType: string | undefined;
  readonly details: unknown;
  readonly retryAfter: string | undefined;

  constructor(params: {
    readonly message: string;
    readonly status: number;
    readonly code?: string | undefined;
    readonly errorType?: string | undefined;
    readonly details?: unknown;
    readonly retryAfter?: string | undefined;
  }) {
    super(params.message);
    this.name = "ModelHubApiError";
    this.status = params.status;
    this.code = params.code;
    this.errorType = params.errorType;
    this.details = params.details;
    this.retryAfter = params.retryAfter;
  }
}

export interface PollOptions {
  readonly pollIntervalMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export type JsonObject = Record<string, unknown>;

const TERMINAL_TASK_STATUSES = new Set([
  "completed",
  "succeeded",
  "failed",
  "cancelled",
  "canceled",
  "error",
]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractTaskId(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  for (const key of ["task_id", "taskId", "id"]) {
    const val = payload[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  for (const nestedKey of ["data", "task"]) {
    const nested = payload[nestedKey];
    if (isRecord(nested)) {
      const nestedId = extractTaskId(nested);
      if (nestedId) {
        return nestedId;
      }
    }
  }
  return undefined;
}

export function extractTaskStatus(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  const direct = payload.status;
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct.trim().toLowerCase();
  }
  for (const nestedKey of ["data", "task"]) {
    const nested = payload[nestedKey];
    if (isRecord(nested)) {
      const nestedStatus = extractTaskStatus(nested);
      if (nestedStatus) {
        return nestedStatus;
      }
    }
  }
  return undefined;
}

export function isTerminalTaskStatus(status: string | undefined): boolean {
  if (!status) {
    return false;
  }
  return TERMINAL_TASK_STATUSES.has(status.toLowerCase());
}

function parseErrorEnvelope(
  status: number,
  body: unknown,
  fallbackText: string,
  retryAfter: string | undefined
): ModelHubApiError {
  let message = fallbackText || `ModelHub API request failed with HTTP ${status}`;
  let code: string | undefined;
  let errorType: string | undefined;

  if (isRecord(body)) {
    const errObj = isRecord(body.error) ? body.error : body;
    if (typeof errObj.message === "string" && errObj.message.trim().length > 0) {
      message = errObj.message.trim();
    } else if (typeof body.message === "string" && body.message.trim().length > 0) {
      message = body.message.trim();
    }
    if (typeof errObj.code === "string" || typeof errObj.code === "number") {
      code = String(errObj.code);
    } else if (typeof body.code === "string" || typeof body.code === "number") {
      code = String(body.code);
    }
    if (typeof errObj.type === "string") {
      errorType = errObj.type;
    }
  }

  return new ModelHubApiError({
    message,
    status,
    code,
    errorType,
    details: body,
    retryAfter,
  });
}

export class ModelHubClient {
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly pricingCache: TtlCache<PricingResponse>;
  private readonly modelsCache: TtlCache<ModelsCatalogResponse>;

  constructor(options: ModelHubClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    const trimmedKey = options.apiKey?.trim();
    this.apiKey = trimmedKey && trimmedKey.length > 0 ? trimmedKey : undefined;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
    const ttlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.pricingCache = new TtlCache<PricingResponse>({ ttlMs, now: this.now });
    this.modelsCache = new TtlCache<ModelsCatalogResponse>({ ttlMs, now: this.now });
  }

  hasApiKey(): boolean {
    return this.apiKey !== undefined;
  }

  clearCaches(): void {
    this.pricingCache.clear();
    this.modelsCache.clear();
  }

  async getPricing(options?: { readonly bypassCache?: boolean }): Promise<PricingResponse> {
    return this.pricingCache.getOrLoad(async () => {
      const raw = await this.requestJson({
        method: "GET",
        path: "/api/pricing",
        requireAuth: false,
      });
      return PricingResponseSchema.parse(raw);
    }, options);
  }

  async getModels(options?: {
    readonly bypassCache?: boolean;
  }): Promise<ModelsCatalogResponse> {
    return this.modelsCache.getOrLoad(async () => {
      const raw = await this.requestJson({
        method: "GET",
        path: "/v1/models",
        requireAuth: false,
      });
      return ModelsCatalogResponseSchema.parse(raw);
    }, options);
  }

  async createVideoGeneration(payload: JsonObject): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "POST",
      path: "/v1/videos/generations",
      body: payload,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async getVideoTask(taskId: string): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "GET",
      path: `/v1/videos/tasks/${encodeURIComponent(taskId)}`,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async pollVideoTask(
    taskId: string,
    options?: PollOptions
  ): Promise<{ readonly task: JsonObject; readonly timed_out: boolean; readonly polls: number }> {
    return this.pollUntilTerminal(() => this.getVideoTask(taskId), options);
  }

  async createImageGeneration(payload: JsonObject): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "POST",
      path: "/v1/images/generations",
      body: payload,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async createImageComposition(payload: JsonObject): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "POST",
      path: "/v1/images/compositions",
      body: payload,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async createAudioGeneration(payload: JsonObject): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "POST",
      path: "/v1/audio/generations",
      body: payload,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async getAudioTask(taskId: string): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "GET",
      path: `/v1/audio/tasks/${encodeURIComponent(taskId)}`,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  async pollAudioTask(
    taskId: string,
    options?: PollOptions
  ): Promise<{ readonly task: JsonObject; readonly timed_out: boolean; readonly polls: number }> {
    return this.pollUntilTerminal(() => this.getAudioTask(taskId), options);
  }

  async listAudioVoices(): Promise<unknown> {
    return this.requestJson({
      method: "GET",
      path: "/v1/audio/voices",
      requireAuth: true,
    });
  }

  async createChatCompletion(payload: JsonObject): Promise<JsonObject> {
    const data = await this.requestJson({
      method: "POST",
      path: "/v1/chat/completions",
      body: payload,
      requireAuth: true,
    });
    return isRecord(data) ? data : { data };
  }

  private async pollUntilTerminal(
    fetcher: () => Promise<JsonObject>,
    options?: PollOptions
  ): Promise<{ readonly task: JsonObject; readonly timed_out: boolean; readonly polls: number }> {
    const pollIntervalMs = Math.max(50, options?.pollIntervalMs ?? 3000);
    const timeoutMs = Math.max(pollIntervalMs, options?.timeoutMs ?? 300_000);
    const deadline = this.now() + timeoutMs;

    let polls = 0;
    let latest: JsonObject = {};

    while (true) {
      polls += 1;
      latest = await fetcher();
      const status = extractTaskStatus(latest);
      if (isTerminalTaskStatus(status)) {
        return { task: latest, timed_out: false, polls };
      }
      if (this.now() >= deadline) {
        return { task: latest, timed_out: true, polls };
      }
      const remaining = deadline - this.now();
      await this.sleepImpl(Math.min(pollIntervalMs, Math.max(0, remaining)));
    }
  }

  private async requestJson(params: {
    readonly method: "GET" | "POST";
    readonly path: string;
    readonly body?: JsonObject | undefined;
    readonly requireAuth: boolean;
  }): Promise<unknown> {
    if (params.requireAuth && !this.apiKey) {
      throw new MissingApiKeyError(`${params.method} ${params.path}`);
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "@modelhub-cc/mcp-server/0.1.0",
    };

    if (params.requireAuth && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let serializedBody: string | undefined;
    if (params.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(params.body);
    }

    const url = `${this.baseUrl}${params.path}`;
    const response = await this.fetchImpl(url, {
      method: params.method,
      headers,
      body: serializedBody,
    });

    const rawText = await response.text();
    let parsed: unknown = undefined;
    if (rawText.length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = undefined;
      }
    }

    if (!response.ok) {
      throw parseErrorEnvelope(
        response.status,
        parsed,
        rawText.slice(0, 500),
        response.headers.get("retry-after") ?? undefined
      );
    }

    if (parsed === undefined) {
      throw new ModelHubApiError({
        message: `Expected JSON response from ${params.path}, received non-JSON body.`,
        status: response.status,
        details: rawText.slice(0, 500),
      });
    }

    return parsed;
  }
}
