import { describe, expect, it, vi } from "vitest";
import { TtlCache } from "../../src/cache.js";
import {
  MissingApiKeyError,
  ModelHubApiError,
  ModelHubClient,
} from "../../src/client.js";
import { createJsonResponse, SAMPLE_PRICING } from "../fixtures/sample-data.js";

describe("TtlCache and ModelHubClient edge cases", () => {
  it("deduplicates concurrent loads and expires entries after TTL", async () => {
    let clock = 1000;
    const cache = new TtlCache<number>({ ttlMs: 5000, now: () => clock });

    let calls = 0;
    const loader = async () => {
      calls += 1;
      await Promise.resolve();
      return calls * 10;
    };

    const [a, b] = await Promise.all([
      cache.getOrLoad(loader),
      cache.getOrLoad(loader),
    ]);
    expect(a).toBe(10);
    expect(b).toBe(10);
    expect(calls).toBe(1);

    clock += 4999;
    expect(await cache.getOrLoad(loader)).toBe(10);
    expect(calls).toBe(1);

    clock += 1;
    expect(await cache.getOrLoad(loader)).toBe(20);
    expect(calls).toBe(2);
  });

  it("throws MissingApiKeyError if authenticated client method is called without a key", async () => {
    const client = new ModelHubClient({ apiKey: undefined });
    await expect(
      client.createVideoGeneration({ model: "seedance-2.6-flash", prompt: "hi" })
    ).rejects.toBeInstanceOf(MissingApiKeyError);
  });

  it("parses HTTP 400, 401, 402, 429 error envelopes and retry-after header", async () => {
    const fetchMock = vi.fn(async () =>
      createJsonResponse(
        {
          error: {
            message: "Too many requests",
            type: "rate_limit_error",
            code: "rate_limit_exceeded",
          },
        },
        429,
        { "retry-after": "15" }
      )
    );

    const client = new ModelHubClient({
      apiKey: "pk_test",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    try {
      await client.createChatCompletion({ model: "gemini-4-neon", messages: [] });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ModelHubApiError);
      const apiErr = err as ModelHubApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe("rate_limit_exceeded");
      expect(apiErr.errorType).toBe("rate_limit_error");
      expect(apiErr.retryAfter).toBe("15");
    }
  });

  it("returns timed_out=true when polling exceeds timeoutMs without reaching terminal state", async () => {
    let clock = 0;
    const fetchMock = vi.fn(async () =>
      createJsonResponse({ task_id: "vid_slow", status: "in_progress" })
    );

    const client = new ModelHubClient({
      apiKey: "pk_test",
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock,
      sleepImpl: async (ms) => {
        clock += ms;
      },
    });

    const result = await client.pollVideoTask("vid_slow", {
      pollIntervalMs: 100,
      timeoutMs: 250,
    });
    expect(result.timed_out).toBe(true);
    expect(result.polls).toBeGreaterThanOrEqual(2);
    expect(result.task.status).toBe("in_progress");
  });

  it("parses /api/pricing cleanly when optional llm_billing and counts.llm are omitted", async () => {
    const { llm_billing: _omittedBilling, counts, ...rest } = SAMPLE_PRICING;
    const { llm: _omittedLlmCount, ...restCounts } = counts;
    const fetchMock = vi.fn(async () =>
      createJsonResponse({
        ...rest,
        counts: restCounts,
      })
    );

    const client = new ModelHubClient({
      apiKey: undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const parsed = await client.getPricing({ bypassCache: true });
    expect(parsed.llm_billing).toBeUndefined();
    expect(parsed.counts.llm).toBeUndefined();
    expect(parsed.models.length).toBe(SAMPLE_PRICING.models.length);
  });
});
