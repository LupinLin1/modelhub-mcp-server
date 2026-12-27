import { describe, expect, it } from "vitest";
import {
  buildModelHubLinks,
  DEFAULT_BASE_URL,
  DEFAULT_CACHE_TTL_MS,
  loadConfig,
  normalizeBaseUrl,
  withUtm,
} from "../../src/config.js";

describe("config and UTM attribution", () => {
  it("appends mandatory runtime UTM parameters to all ModelHub links", () => {
    const links = buildModelHubLinks();
    expect(links.register).toBe(
      "https://modelhub.cc/register?utm_source=mcp&utm_medium=npm"
    );
    expect(links.pricing).toBe(
      "https://modelhub.cc/pricing?utm_source=mcp&utm_medium=npm"
    );
    expect(links.quickStart).toBe(
      "https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=npm"
    );
    expect(links.models).toBe(
      "https://modelhub.cc/models?utm_source=mcp&utm_medium=npm"
    );
    expect(links.modelPage("seedance-2.6-flash")).toBe(
      "https://modelhub.cc/models/seedance-2.6-flash?utm_source=mcp&utm_medium=npm"
    );
  });

  it("preserves existing query params and overwrites UTM cleanly without duplicating", () => {
    const url = withUtm(
      "https://modelhub.cc/pricing?lang=en&utm_source=old#tiers",
      "npm"
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get("lang")).toBe("en");
    expect(parsed.searchParams.get("utm_source")).toBe("mcp");
    expect(parsed.searchParams.get("utm_medium")).toBe("npm");
    expect(parsed.hash).toBe("#tiers");
    expect(parsed.searchParams.getAll("utm_source")).toHaveLength(1);
  });

  it("supports custom MODELHUB_BASE_URL and trims trailing slashes and API keys", () => {
    const cfg = loadConfig({
      MODELHUB_API_KEY: "  pk_test_12345  ",
      MODELHUB_BASE_URL: "https://staging.modelhub.cc///",
      MODELHUB_CACHE_TTL_MS: "60000",
    });

    expect(cfg.apiKey).toBe("pk_test_12345");
    expect(cfg.baseUrl).toBe("https://staging.modelhub.cc");
    expect(cfg.cacheTtlMs).toBe(60_000);

    const links = buildModelHubLinks(cfg.baseUrl, "npm");
    expect(links.register).toBe(
      "https://staging.modelhub.cc/register?utm_source=mcp&utm_medium=npm"
    );
  });

  it("falls back to defaults when environment variables are absent or blank", () => {
    const cfg = loadConfig({ MODELHUB_API_KEY: "   " });
    expect(cfg.apiKey).toBeUndefined();
    expect(cfg.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(cfg.cacheTtlMs).toBe(DEFAULT_CACHE_TTL_MS);
  });

  it("rejects non-http(s) base URLs", () => {
    expect(() => normalizeBaseUrl("ftp://modelhub.cc")).toThrow(
      /protocol must be http: or https:/
    );
    expect(() => normalizeBaseUrl("not-a-url")).toThrow(
      /Invalid MODELHUB_BASE_URL/
    );
  });
});
