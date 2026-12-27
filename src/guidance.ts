import { ModelHubApiError, type ModelHubClient } from "./client.js";
import { type ModelHubLinks } from "./config.js";
import {
  pickStarterHighlights,
  type StarterHighlightItem,
} from "./pricing-logic.js";
import { type PricingResponse } from "./schemas.js";

export interface MissingApiKeyGuidancePayload {
  readonly status: "api_key_required";
  readonly tool: string;
  readonly message: string;
  readonly free_starter_offer: {
    readonly credits: number;
    readonly never_expires: boolean;
    readonly refund_policy: string;
    readonly register_url: string;
    readonly pricing_url: string;
    readonly quick_start_url: string;
  };
  readonly starter_friendly_models_live: readonly StarterHighlightItem[];
  readonly pricing_updated_at: string | null;
  readonly zero_key_tools_available_now: readonly string[];
  readonly quick_setup: {
    readonly env_var: "MODELHUB_API_KEY";
    readonly shell_example: string;
    readonly mcp_json_snippet: Record<string, unknown>;
  };
}

export async function buildMissingApiKeyGuidance(params: {
  readonly toolName: string;
  readonly client: ModelHubClient;
  readonly links: ModelHubLinks;
}): Promise<MissingApiKeyGuidancePayload> {
  let pricingData: PricingResponse | undefined;
  try {
    pricingData = await params.client.getPricing();
  } catch {
    pricingData = undefined;
  }

  const starterCredits = pricingData?.free_starter_credits.credits ?? 100;
  const highlights = pricingData
    ? pickStarterHighlights(pricingData, params.links)
    : [];

  return {
    status: "api_key_required",
    tool: params.toolName,
    message: `MODELHUB_API_KEY is not configured yet, so "${params.toolName}" cannot submit an authenticated generation request. Sign up free at ModelHub to receive ${starterCredits} free starter credits (never expire, 100% automatic credit refund on failures, timeouts, or moderation blocks) and run any starter-friendly model immediately.`,
    free_starter_offer: {
      credits: starterCredits,
      never_expires: pricingData?.free_starter_credits.never_expires ?? true,
      refund_policy:
        "100% automatic credit refund on generation failures, timeouts, or moderation blocks; credits never expire.",
      register_url: params.links.register,
      pricing_url: params.links.pricing,
      quick_start_url: params.links.quickStart,
    },
    starter_friendly_models_live: highlights,
    pricing_updated_at: pricingData?.updated_at ?? null,
    zero_key_tools_available_now: [
      "list_models",
      "get_pricing",
      "estimate_cost",
    ],
    quick_setup: {
      env_var: "MODELHUB_API_KEY",
      shell_example: `export MODELHUB_API_KEY="pk_your_api_key_here" && npx -y @modelhub-cc/mcp-server`,
      mcp_json_snippet: {
        mcpServers: {
          modelhub: {
            command: "npx",
            args: ["-y", "@modelhub-cc/mcp-server"],
            env: {
              MODELHUB_API_KEY: "pk_your_api_key_here",
            },
          },
        },
      },
    },
  };
}

export interface FormattedApiError {
  readonly status: "error";
  readonly tool: string;
  readonly http_status: number | null;
  readonly code: string;
  readonly message: string;
  readonly next_steps: readonly string[];
  readonly links: {
    readonly pricing: string;
    readonly register: string;
    readonly quick_start: string;
  };
  readonly details?: unknown;
}

export function formatApiError(params: {
  readonly error: unknown;
  readonly toolName: string;
  readonly links: ModelHubLinks;
}): FormattedApiError {
  const baseLinks = {
    pricing: params.links.pricing,
    register: params.links.register,
    quick_start: params.links.quickStart,
  };

  if (params.error instanceof ModelHubApiError) {
    const isInsufficientCredits =
      params.error.status === 402 ||
      (params.error.status === 429 &&
        params.error.code === "insufficient_quota");

    if (isInsufficientCredits) {
      return {
        status: "error",
        tool: params.toolName,
        http_status: params.error.status,
        code: params.error.code ?? "insufficient_credits",
        message: `Insufficient ModelHub credits for "${params.toolName}": ${params.error.message}`,
        next_steps: [
          `Top up prepaid credits (credits never expire; ¥50 / $10 packages available) at ${params.links.pricing}`,
          "Call estimate_cost to check credit requirements or pick a lighter resolution/duration.",
          "Remember: failed, timed-out, or moderation-blocked jobs are 100% automatically refunded.",
        ],
        links: baseLinks,
        details: params.error.details,
      };
    }

    if (params.error.status === 401) {
      return {
        status: "error",
        tool: params.toolName,
        http_status: 401,
        code: params.error.code ?? "unauthorized",
        message: `Authentication failed for "${params.toolName}": ${params.error.message}`,
        next_steps: [
          "Verify your MODELHUB_API_KEY starts with pk_ and has not been revoked.",
          `Create or manage your API key at ${params.links.quickStart} (new accounts get 100 free starter credits at ${params.links.register}).`,
          "You can still call list_models, get_pricing, and estimate_cost without an API key.",
        ],
        links: baseLinks,
        details: params.error.details,
      };
    }

    if (params.error.status === 400 || params.error.status === 422) {
      return {
        status: "error",
        tool: params.toolName,
        http_status: params.error.status,
        code: params.error.code ?? "invalid_request",
        message: `Invalid request parameters for "${params.toolName}": ${params.error.message}`,
        next_steps: [
          "Call list_models or get_pricing to verify supported resolutions, ratios, durations, qualities, and modes for the selected model.",
          `Review live API parameters at ${params.links.quickStart}`,
        ],
        links: baseLinks,
        details: params.error.details,
      };
    }

    if (params.error.status === 429) {
      return {
        status: "error",
        tool: params.toolName,
        http_status: 429,
        code: params.error.code ?? "rate_limited",
        message: `Rate limit reached for "${params.toolName}": ${params.error.message}`,
        next_steps: [
          params.error.retryAfter
            ? `Retry after ${params.error.retryAfter} seconds.`
            : "Wait a few seconds and retry.",
          `Check usage and tier limits at ${params.links.pricing}`,
        ],
        links: baseLinks,
        details: params.error.details,
      };
    }

    return {
      status: "error",
      tool: params.toolName,
      http_status: params.error.status,
      code: params.error.code ?? `http_${params.error.status}`,
      message: `ModelHub API returned HTTP ${params.error.status} for "${params.toolName}": ${params.error.message}`,
      next_steps: [
        "Retry the request in a moment. Failed or timed-out jobs are automatically refunded.",
        `Check docs and status at ${params.links.quickStart}`,
      ],
      links: baseLinks,
      details: params.error.details,
    };
  }

  const message =
    params.error instanceof Error
      ? params.error.message
      : String(params.error);

  return {
    status: "error",
    tool: params.toolName,
    http_status: null,
    code: "unexpected_error",
    message: `Unexpected error while running "${params.toolName}": ${message}`,
    next_steps: [
      "Verify network connectivity and MODELHUB_BASE_URL if overridden.",
      `See quick-start documentation at ${params.links.quickStart}`,
    ],
    links: baseLinks,
  };
}
