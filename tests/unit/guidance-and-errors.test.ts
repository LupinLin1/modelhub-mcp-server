import { describe, expect, it, vi } from "vitest";
import { ModelHubApiError, ModelHubClient } from "../../src/client.js";
import { buildModelHubLinks } from "../../src/config.js";
import { buildMissingApiKeyGuidance, formatApiError } from "../../src/guidance.js";
import { createJsonResponse, SAMPLE_PRICING } from "../fixtures/sample-data.js";

const links = buildModelHubLinks("https://modelhub.cc", "npm");

describe("zero-key guidance and HTTP error handling", () => {
  it("builds rich live-priced onboarding guidance when MODELHUB_API_KEY is missing", async () => {
    const fetchMock = vi.fn(async () => createJsonResponse(SAMPLE_PRICING));
    const client = new ModelHubClient({
      apiKey: undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const guidance = await buildMissingApiKeyGuidance({
      toolName: "generate_video",
      client,
      links,
    });

    expect(guidance.status).toBe("api_key_required");
    expect(guidance.free_starter_offer.credits).toBe(100);
    expect(guidance.free_starter_offer.register_url).toBe(
      "https://modelhub.cc/register?utm_source=mcp&utm_medium=npm"
    );
    expect(guidance.free_starter_offer.pricing_url).toBe(
      "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
    );
    expect(guidance.free_starter_offer.quick_start_url).toBe(
      "https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=npm"
    );
    expect(guidance.free_starter_offer.refund_policy).toContain("100%");
    expect(guidance.starter_friendly_models_live.length).toBeGreaterThanOrEqual(4);
    expect(guidance.zero_key_tools_available_now).toEqual([
      "list_models",
      "get_pricing",
      "estimate_cost",
    ]);
    expect(guidance.quick_setup.env_var).toBe("MODELHUB_API_KEY");
    expect(guidance.quick_setup.shell_example).toContain("MODELHUB_API_KEY");
  });

  it("still returns structured UTM onboarding guidance if /api/pricing fetch fails", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    const client = new ModelHubClient({
      apiKey: undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const guidance = await buildMissingApiKeyGuidance({
      toolName: "generate_image",
      client,
      links,
    });

    expect(guidance.status).toBe("api_key_required");
    expect(guidance.free_starter_offer.register_url).toContain(
      "utm_source=mcp&utm_medium=npm"
    );
    expect(guidance.starter_friendly_models_live).toEqual([]);
  });

  it("formats HTTP 402 insufficient credits with UTM top-up guidance", () => {
    const formatted = formatApiError({
      error: new ModelHubApiError({
        status: 402,
        code: "insufficient_credits",
        message: "Not enough credits: need 156, balance 100",
      }),
      toolName: "generate_video",
      links,
    });

    expect(formatted.http_status).toBe(402);
    expect(formatted.code).toBe("insufficient_credits");
    expect(formatted.message).toContain("Insufficient ModelHub credits");
    expect(formatted.links.pricing).toBe(
      "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
    );
    expect(formatted.next_steps.join(" ")).toContain(
      "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
    );
  });

  it("formats HTTP 401 unauthorized with key-check and UTM registration links", () => {
    const formatted = formatApiError({
      error: new ModelHubApiError({
        status: 401,
        code: "invalid_api_key",
        message: "API key is invalid or revoked",
      }),
      toolName: "chat_completion",
      links,
    });

    expect(formatted.http_status).toBe(401);
    expect(formatted.message).toContain("Authentication failed");
    expect(formatted.links.register).toBe(
      "https://modelhub.cc/register?utm_source=mcp&utm_medium=npm"
    );
    expect(formatted.links.quick_start).toBe(
      "https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=npm"
    );
  });

  it("formats HTTP 400 validation errors with actionable parameter hints", () => {
    const formatted = formatApiError({
      error: new ModelHubApiError({
        status: 400,
        code: "invalid_parameter",
        message: "duration must be between 4 and 15",
      }),
      toolName: "generate_video",
      links,
    });

    expect(formatted.http_status).toBe(400);
    expect(formatted.message).toContain("Invalid request parameters");
    expect(formatted.next_steps.join(" ")).toContain("list_models");
  });
});
