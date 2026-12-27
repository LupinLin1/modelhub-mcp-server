import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createModelHubServer } from "../../src/server.js";

const describeLive =
  process.env.SKIP_LIVE_SMOKE === "1" ? describe.skip : describe;

describeLive("ModelHub live read-only API smoke test", () => {
  it("connects to https://modelhub.cc/api/pricing and /v1/models without an API key and parses all schemas", async () => {
    const { server } = createModelHubServer({
      config: {
        apiKey: undefined,
        baseUrl: "https://modelhub.cc",
      },
    });
    const client = new Client({ name: "smoke-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      // 1. Live list_models (no key)
      const listRes = await client.callTool({
        name: "list_models",
        arguments: {},
      });
      expect(listRes.isError).not.toBe(true);
      const listJson = JSON.parse(
        ((listRes.content as Array<{ text: string }>)[0]!).text
      ) as {
        count: number;
        models: Array<{ id: string; media_type: string; model_url: string }>;
        links: Record<string, string>;
      };
      expect(listJson.count).toBeGreaterThanOrEqual(20);
      expect(listJson.links.register).toBe(
        "https://modelhub.cc/register?utm_source=mcp&utm_medium=npm"
      );
      expect(
        listJson.models.every((m) =>
          m.model_url.includes("utm_source=mcp&utm_medium=npm")
        )
      ).toBe(true);

      // 2. Live get_pricing (no key)
      const pricingRes = await client.callTool({
        name: "get_pricing",
        arguments: { model: "seedance-2.6-flash" },
      });
      expect(pricingRes.isError).not.toBe(true);
      const pricingJson = JSON.parse(
        ((pricingRes.content as Array<{ text: string }>)[0]!).text
      ) as {
        model: { slug: string; pricing: { kind: string } };
        links: Record<string, string>;
      };
      expect(pricingJson.model.slug).toBe("seedance-2.6-flash");
      expect(pricingJson.model.pricing.kind).toBe("per_second");
      expect(pricingJson.links.pricing).toBe(
        "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
      );

      // 3. Live estimate_cost (no key)
      const estRes = await client.callTool({
        name: "estimate_cost",
        arguments: {
          model: "seedance-2.6-flash",
          resolution: "720p",
          duration: 4,
        },
      });
      expect(estRes.isError).not.toBe(true);
      const estJson = JSON.parse(
        ((estRes.content as Array<{ text: string }>)[0]!).text
      ) as {
        estimated_credits_max: number;
        within_free_starter_credits: boolean;
      };
      expect(estJson.estimated_credits_max).toBeGreaterThan(0);
      expect(typeof estJson.within_free_starter_credits).toBe("boolean");

      // 4. Live zero-key onboarding hook pulls live prices
      const onboardingRes = await client.callTool({
        name: "generate_video",
        arguments: {
          model: "seedance-2.6-flash",
          prompt: "Smoke test onboarding only — should never call POST",
        },
      });
      const onboardingJson = JSON.parse(
        ((onboardingRes.content as Array<{ text: string }>)[0]!).text
      ) as {
        status: string;
        starter_friendly_models_live: unknown[];
        free_starter_offer: { register_url: string };
      };
      expect(onboardingJson.status).toBe("api_key_required");
      expect(onboardingJson.starter_friendly_models_live.length).toBeGreaterThanOrEqual(4);
      expect(onboardingJson.free_starter_offer.register_url).toBe(
        "https://modelhub.cc/register?utm_source=mcp&utm_medium=npm"
      );

      // 5. Live MCP resources
      const pricingResource = await client.readResource({
        uri: "modelhub://pricing",
      });
      const modelsResource = await client.readResource({
        uri: "modelhub://models",
      });
      const prJson = JSON.parse(
        (pricingResource.contents[0] as { text: string }).text
      ) as { models: unknown[]; pricing_page_url: string };
      const mrJson = JSON.parse(
        (modelsResource.contents[0] as { text: string }).text
      ) as { data: unknown[] };
      expect(prJson.models.length).toBeGreaterThanOrEqual(20);
      expect(prJson.pricing_page_url).toContain("utm_source=mcp&utm_medium=npm");
      expect(mrJson.data.length).toBeGreaterThanOrEqual(20);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
