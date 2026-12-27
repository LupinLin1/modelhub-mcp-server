export const DEFAULT_BASE_URL = "https://modelhub.cc";
export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
export const UTM_SOURCE = "mcp";
export const DEFAULT_RUNTIME_UTM_MEDIUM = "npm";

export type UtmMedium = "npm" | "github";

export interface ModelHubConfig {
  readonly apiKey: string | undefined;
  readonly baseUrl: string;
  readonly cacheTtlMs: number;
}

export interface ModelHubLinks {
  readonly register: string;
  readonly pricing: string;
  readonly quickStart: string;
  readonly models: string;
  readonly pricingCalculator: string;
  readonly modelPage: (slug: string) => string;
}

export function normalizeBaseUrl(rawUrl: string | undefined): string {
  const candidate = rawUrl?.trim();
  if (!candidate) {
    return DEFAULT_BASE_URL;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(
      `Invalid MODELHUB_BASE_URL "${candidate}": expected an absolute http(s) URL.`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid MODELHUB_BASE_URL "${candidate}": protocol must be http: or https:.`
    );
  }

  return candidate.replace(/\/+$/, "");
}

export function withUtm(url: string, medium: UtmMedium = DEFAULT_RUNTIME_UTM_MEDIUM): string {
  const parsed = new URL(url);
  parsed.searchParams.set("utm_source", UTM_SOURCE);
  parsed.searchParams.set("utm_medium", medium);
  return parsed.toString();
}

export function buildModelHubLinks(
  baseUrl: string = DEFAULT_BASE_URL,
  medium: UtmMedium = DEFAULT_RUNTIME_UTM_MEDIUM
): ModelHubLinks {
  const origin = normalizeBaseUrl(baseUrl);
  return {
    register: withUtm(`${origin}/register`, medium),
    pricing: withUtm(`${origin}/pricing`, medium),
    quickStart: withUtm(`${origin}/quick-start`, medium),
    models: withUtm(`${origin}/models`, medium),
    pricingCalculator: withUtm(`${origin}/tools/pricing-calculator`, medium),
    modelPage: (slug: string) =>
      withUtm(`${origin}/models/${encodeURIComponent(slug)}`, medium),
  };
}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): ModelHubConfig {
  const rawApiKey = env.MODELHUB_API_KEY?.trim();
  const apiKey = rawApiKey && rawApiKey.length > 0 ? rawApiKey : undefined;
  const baseUrl = normalizeBaseUrl(env.MODELHUB_BASE_URL);

  let cacheTtlMs = DEFAULT_CACHE_TTL_MS;
  const rawTtl = env.MODELHUB_CACHE_TTL_MS?.trim();
  if (rawTtl) {
    const parsed = Number(rawTtl);
    if (Number.isFinite(parsed) && parsed >= 0) {
      cacheTtlMs = Math.floor(parsed);
    }
  }

  return {
    apiKey,
    baseUrl,
    cacheTtlMs,
  };
}
