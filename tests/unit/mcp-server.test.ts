import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { createModelHubServer } from "../../src/server.js";
import {
  createJsonResponse,
  SAMPLE_CATALOG,
  SAMPLE_PRICING,
} from "../fixtures/sample-data.js";

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error("Expected text JSON tool response");
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

async function connectTestPair(options: {
  readonly apiKey?: string;
  readonly fetchImpl: typeof fetch;
  readonly cacheTtlMs?: number;
}) {
  const { server } = createModelHubServer({
    config: {
      apiKey: options.apiKey,
      baseUrl: "https://modelhub.cc",
      cacheTtlMs: options.cacheTtlMs ?? 300_000,
    },
    fetchImpl: options.fetchImpl,
    sleepImpl: async () => {},
  });

  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    server,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("ModelHub MCP Server (tools & resources via InMemoryTransport)", () => {
  it("exposes all expected tools and resources and works zero-auth for catalog, pricing, estimate, and onboarding", async () => {
    const fetchCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.endsWith("/api/pricing")) {
        return createJsonResponse(SAMPLE_PRICING);
      }
      if (url.endsWith("/v1/models")) {
        return createJsonResponse(SAMPLE_CATALOG);
      }
      return createJsonResponse({ error: { message: "unexpected" } }, 404);
    });

    const pair = await connectTestPair({
      apiKey: undefined,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    try {
      const toolsList = await pair.client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          "list_models",
          "get_pricing",
          "estimate_cost",
          "generate_video",
          "get_video_task",
          "generate_image",
          "generate_audio",
          "get_audio_task",
          "chat_completion",
        ])
      );

      const resourcesList = await pair.client.listResources();
      expect(resourcesList.resources.map((r) => r.uri)).toEqual(
        expect.arrayContaining(["modelhub://pricing", "modelhub://models"])
      );

      // 1. list_models filtered by media_type=video & starter_friendly=true
      const listRes = await pair.client.callTool({
        name: "list_models",
        arguments: { media_type: "video", starter_friendly: true },
      });
      const listJson = parseToolJson(listRes as never);
      expect(listJson.count).toBe(2); // seedance-2.6-flash & happywan-prime
      expect(
        (listJson.models as Array<{ id: string }>).map((m) => m.id)
      ).toEqual(["seedance-2.6-flash", "happywan-prime"]);
      expect((listJson.links as Record<string, string>).register).toContain(
        "utm_source=mcp&utm_medium=npm"
      );

      // 2. get_pricing (hits cache -> no extra /api/pricing fetch!)
      const pricingRes = await pair.client.callTool({
        name: "get_pricing",
        arguments: { model: "seedream-5.5" },
      });
      const pricingJson = parseToolJson(pricingRes as never);
      expect((pricingJson.model as Record<string, unknown>).slug).toBe("seedream-5.5");
      expect((pricingJson.links as Record<string, string>).pricing).toBe(
        "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
      );

      // 3. estimate_cost
      const estRes = await pair.client.callTool({
        name: "estimate_cost",
        arguments: { model: "seedance-2.6-flash", resolution: "480p", duration: 4 },
      });
      const estJson = parseToolJson(estRes as never);
      expect(estJson.estimated_credits_max).toBe(48);
      expect(estJson.within_free_starter_credits).toBe(true);

      // 4. Calling generate_video without API key returns structured onboarding (NOT a bare 401!)
      const genNoKey = await pair.client.callTool({
        name: "generate_video",
        arguments: { model: "seedance-2.6-flash", prompt: "Sunset waves" },
      });
      expect(genNoKey.isError).not.toBe(true);
      const genNoKeyJson = parseToolJson(genNoKey as never);
      expect(genNoKeyJson.status).toBe("api_key_required");
      expect(
        (genNoKeyJson.free_starter_offer as Record<string, unknown>).register_url
      ).toBe("https://modelhub.cc/register?utm_source=mcp&utm_medium=npm");
      expect(
        (genNoKeyJson.starter_friendly_models_live as unknown[]).length
      ).toBeGreaterThan(0);

      // 5. Read resources (also served from TTL cache)
      const pricingResource = await pair.client.readResource({
        uri: "modelhub://pricing",
      });
      const parsedPricingRes = JSON.parse(
        (pricingResource.contents[0] as { text: string }).text
      ) as Record<string, unknown>;
      expect(parsedPricingRes.pricing_page_url).toBe(
        "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
      );

      const modelsResource = await pair.client.readResource({
        uri: "modelhub://models",
      });
      const parsedModelsRes = JSON.parse(
        (modelsResource.contents[0] as { text: string }).text
      ) as { data: unknown[] };
      expect(parsedModelsRes.data).toHaveLength(SAMPLE_CATALOG.data.length);

      // Verify TTL cache prevented redundant fetches across 6 calls
      expect(fetchCalls.filter((u) => u.endsWith("/api/pricing"))).toHaveLength(1);
      expect(fetchCalls.filter((u) => u.endsWith("/v1/models"))).toHaveLength(1);
    } finally {
      await pair.close();
    }
  });

  it("submits and polls video, image (standard & composition), audio, and chat requests when authenticated", async () => {
    let videoPollCount = 0;
    const seenRequests: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seenRequests.push({
        url,
        method,
        auth: headers.get("Authorization"),
        body,
      });

      if (url.endsWith("/v1/videos/generations")) {
        return createJsonResponse({
          task_id: "vid_task_123",
          status: "queued",
        });
      }
      if (url.endsWith("/v1/videos/tasks/vid_task_123")) {
        videoPollCount += 1;
        if (videoPollCount < 2) {
          return createJsonResponse({ task_id: "vid_task_123", status: "in_progress" });
        }
        return createJsonResponse({
          task_id: "vid_task_123",
          status: "completed",
          video_url: "https://cdn.modelhub.cc/vid_task_123.mp4",
        });
      }
      if (url.endsWith("/v1/images/generations")) {
        return createJsonResponse({
          data: [{ url: "https://cdn.modelhub.cc/img_1.png" }],
        });
      }
      if (url.endsWith("/v1/images/compositions")) {
        return createJsonResponse({
          data: [{ url: "https://cdn.modelhub.cc/comp_1.png" }],
        });
      }
      if (url.endsWith("/v1/audio/generations")) {
        return createJsonResponse({
          task_id: "aud_task_999",
          status: "queued",
        });
      }
      if (url.endsWith("/v1/audio/tasks/aud_task_999")) {
        return createJsonResponse({
          task_id: "aud_task_999",
          status: "completed",
          outputs: { audio_urls: ["https://cdn.modelhub.cc/aud_999.mp3"] },
        });
      }
      if (url.endsWith("/v1/chat/completions")) {
        return createJsonResponse({
          id: "chatcmpl_1",
          model: "gemini-4-neon",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Storyboard ready." },
              finish_reason: "stop",
            },
          ],
        });
      }

      return createJsonResponse({ error: { message: "Not found" } }, 404);
    });

    const pair = await connectTestPair({
      apiKey: "pk_live_secret_test",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    try {
      // Video submit (wait=false default) with first/last frame URLs
      const vidSubmit = await pair.client.callTool({
        name: "generate_video",
        arguments: {
          model: "seedance-2.6-flash",
          prompt: "Smooth dolly zoom",
          first_frame_url: "https://example.com/start.jpg",
          last_frame_url: "https://example.com/end.jpg",
          resolution: "720p",
          duration: 4,
        },
      });
      const vidSubmitJson = parseToolJson(vidSubmit as never);
      expect(vidSubmitJson.status).toBe("submitted");
      expect(vidSubmitJson.task_id).toBe("vid_task_123");
      const vidReq = seenRequests.find((r) => r.url.endsWith("/v1/videos/generations"))!;
      expect(vidReq.auth).toBe("Bearer pk_live_secret_test");
      expect(vidReq.body).toMatchObject({
        model: "seedance-2.6-flash",
        functionMode: "first_last_frames",
        image_file_1: "https://example.com/start.jpg",
        image_file_2: "https://example.com/end.jpg",
        resolution: "720p",
        duration: 4,
      });

      // Video submit with wait=true polls until completed
      const vidWait = await pair.client.callTool({
        name: "generate_video",
        arguments: {
          model: "seedance-2.6-flash",
          prompt: "Ocean waves",
          wait: true,
          poll_interval_ms: 50,
          timeout_ms: 5000,
        },
      });
      const vidWaitJson = parseToolJson(vidWait as never);
      expect(vidWaitJson.status).toBe("completed_poll");
      expect(vidWaitJson.polls).toBe(2);
      expect((vidWaitJson.result as Record<string, unknown>).video_url).toBe(
        "https://cdn.modelhub.cc/vid_task_123.mp4"
      );

      // Direct get_video_task
      const getVid = await pair.client.callTool({
        name: "get_video_task",
        arguments: { task_id: "vid_task_123" },
      });
      expect(parseToolJson(getVid as never).status).toBe("completed");

      // Image standard generation
      const imgStd = await pair.client.callTool({
        name: "generate_image",
        arguments: {
          model: "seedream-5.5",
          prompt: "Minimalist coffee cup",
          resolution: "2k",
          n: 2,
        },
      });
      const imgStdJson = parseToolJson(imgStd as never);
      expect(imgStdJson.endpoint).toBe("/v1/images/generations");
      const imgStdReq = seenRequests.find((r) =>
        r.url.endsWith("/v1/images/generations")
      )!;
      expect(imgStdReq.body).toMatchObject({
        model: "seedream-5.5",
        image_count: 2,
        resolution: "2k",
      });

      // Image composition with reference_image_urls
      const imgComp = await pair.client.callTool({
        name: "generate_image",
        arguments: {
          model: "seedream-5.5",
          prompt: "Blend style",
          reference_image_urls: ["https://example.com/ref1.png"],
        },
      });
      expect(parseToolJson(imgComp as never).endpoint).toBe(
        "/v1/images/compositions"
      );
      const imgCompReq = seenRequests.find((r) =>
        r.url.endsWith("/v1/images/compositions")
      )!;
      expect(imgCompReq.body).toMatchObject({
        image_file_1: "https://example.com/ref1.png",
      });

      // Audio submit + poll
      const audWait = await pair.client.callTool({
        name: "generate_audio",
        arguments: {
          mode: "tts",
          text: "Hello ModelHub",
          voice_id: "voice_en_1",
          wait: true,
          poll_interval_ms: 50,
        },
      });
      const audWaitJson = parseToolJson(audWait as never);
      expect(audWaitJson.status).toBe("completed_poll");
      expect(audWaitJson.task_id).toBe("aud_task_999");

      // Chat completion
      const chatRes = await pair.client.callTool({
        name: "chat_completion",
        arguments: {
          model: "gemini-4-neon",
          messages: [{ role: "user", content: "Hello" }],
          reasoning_effort: "medium",
        },
      });
      const chatJson = parseToolJson(chatRes as never);
      expect(chatJson.status).toBe("ok");
      expect((chatJson.result as Record<string, unknown>).id).toBe("chatcmpl_1");
    } finally {
      await pair.close();
    }
  });

  it("returns structured UTM top-up error when API returns HTTP 402", async () => {
    const fetchMock = vi.fn(async () =>
      createJsonResponse(
        {
          error: {
            code: "insufficient_credits",
            message: "Insufficient balance for seedance-2.6",
          },
        },
        402
      )
    );

    const pair = await connectTestPair({
      apiKey: "pk_low_balance",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    try {
      const res = await pair.client.callTool({
        name: "generate_video",
        arguments: { model: "seedance-2.6", prompt: "Cinematic shot" },
      });
      expect(res.isError).toBe(true);
      const json = parseToolJson(res as never);
      expect(json.http_status).toBe(402);
      expect((json.links as Record<string, string>).pricing).toBe(
        "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
      );
    } finally {
      await pair.close();
    }
  });
});
