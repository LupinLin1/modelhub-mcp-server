import { describe, expect, it } from "vitest";
import { buildModelHubLinks } from "../../src/config.js";
import {
  computeStarterEligibility,
  estimateModelCost,
  pickStarterHighlights,
} from "../../src/pricing-logic.js";
import { SAMPLE_PRICING } from "../fixtures/sample-data.js";

const links = buildModelHubLinks("https://modelhub.cc", "npm");

describe("starter eligibility and cost estimation", () => {
  it("correctly evaluates starter_friendly across video edge cases", () => {
    const bySlug = new Map(SAMPLE_PRICING.models.map((m) => [m.slug, m]));

    // allow_free_trial: false -> never starter friendly
    const s26 = computeStarterEligibility(
      bySlug.get("seedance-2.6")!,
      SAMPLE_PRICING
    );
    expect(s26.starter_friendly).toBe(false);
    expect(s26.allow_free_trial).toBe(false);

    // allow_free_trial: true, but 480p 27 cr/s * 4s = 108 cr > 100 free credits -> false
    const s20 = computeStarterEligibility(
      bySlug.get("seedance-2.0")!,
      SAMPLE_PRICING
    );
    expect(s20.starter_friendly).toBe(false);
    expect(s20.min_runnable_credits).toBe(108);

    // 480p 12 cr/s * 4s = 48 cr <= 100 -> true (2 runs)
    const s26f = computeStarterEligibility(
      bySlug.get("seedance-2.6-flash")!,
      SAMPLE_PRICING
    );
    expect(s26f.starter_friendly).toBe(true);
    expect(s26f.min_runnable_credits).toBe(48);
    expect(s26f.max_runs_on_free_credits).toBe(2);

    // Exact boundary: 480p 25 cr/s * 4s = 100 cr <= 100 -> true (1 run)
    const hwp = computeStarterEligibility(
      bySlug.get("happywan-prime")!,
      SAMPLE_PRICING
    );
    expect(hwp.starter_friendly).toBe(true);
    expect(hwp.min_runnable_credits).toBe(100);
    expect(hwp.max_runs_on_free_credits).toBe(1);
  });

  it("estimates video cost and free starter credits fit accurately", () => {
    const fit = estimateModelCost(
      SAMPLE_PRICING,
      { model: "seedance-2.6-flash", resolution: "720P", duration: 5 },
      links
    );
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.estimate.estimated_credits_min).toBe(90);
    expect(fit.estimate.estimated_cny_min).toBe(0.9);
    expect(fit.estimate.estimated_usd_min).toBe(0.15);
    expect(fit.estimate.within_free_starter_credits).toBe(true);
    expect(fit.estimate.remaining_free_credits_after).toBe(10);
    expect(fit.estimate.links.register).toContain("utm_source=mcp&utm_medium=npm");

    const over = estimateModelCost(
      SAMPLE_PRICING,
      { model: "seedance-2.6-flash", resolution: "720p", duration: 10 },
      links
    );
    expect(over.ok).toBe(true);
    if (!over.ok) return;
    expect(over.estimate.estimated_credits_max).toBe(180);
    expect(over.estimate.within_free_starter_credits).toBe(false);
    expect(over.estimate.remaining_free_credits_after).toBeNull();
  });

  it("estimates image cost with resolution aliases, quality, and count n", () => {
    const res = estimateModelCost(
      SAMPLE_PRICING,
      { model: "gpt-image-2", resolution: "1080p", quality: "low", n: 4 },
      links
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.estimate.matched_tier).toBe("1k/low");
    expect(res.estimate.estimated_credits_max).toBe(20);
    expect(res.estimate.estimated_cny_max).toBe(0.2);
    expect(res.estimate.within_free_starter_credits).toBe(true);
    expect(res.estimate.remaining_free_credits_after).toBe(80);

    const over = estimateModelCost(
      SAMPLE_PRICING,
      { model: "gpt-image-2", resolution: "2k", quality: "high", n: 5 },
      links
    );
    expect(over.ok).toBe(true);
    if (!over.ok) return;
    expect(over.estimate.estimated_credits_max).toBe(125);
    expect(over.estimate.within_free_starter_credits).toBe(false);
    expect(over.estimate.warnings.some((w) => w.includes("max_output_count"))).toBe(true);
  });

  it("estimates audio cost including omni_dubbing audio vs video tier mapping", () => {
    const audioOnly = estimateModelCost(
      SAMPLE_PRICING,
      { model: "seed-audio-1.5", mode: "omni_dubbing", duration: 20 },
      links
    );
    expect(audioOnly.ok).toBe(true);
    if (!audioOnly.ok) return;
    expect(audioOnly.estimate.matched_tier).toBe("omni_dubbing_audio");
    expect(audioOnly.estimate.estimated_credits_max).toBe(10);
    expect(audioOnly.estimate.within_free_starter_credits).toBe(true);

    const withVideo = estimateModelCost(
      SAMPLE_PRICING,
      {
        model: "seed-audio-1.5",
        mode: "omni_dubbing",
        has_video_reference: true,
        duration: 50,
      },
      links
    );
    expect(withVideo.ok).toBe(true);
    if (!withVideo.ok) return;
    expect(withVideo.estimate.matched_tier).toBe("omni_dubbing_video");
    expect(withVideo.estimate.estimated_credits_max).toBe(120);
    expect(withVideo.estimate.within_free_starter_credits).toBe(false);
  });

  it("estimates LLM token cost and enforces the 1-credit minimum billable floor", () => {
    const tiny = estimateModelCost(
      SAMPLE_PRICING,
      { model: "gemini-4-neon", input_tokens: 500, output_tokens: 100 },
      links
    );
    expect(tiny.ok).toBe(true);
    if (!tiny.ok) return;
    expect(tiny.estimate.estimated_credits_max).toBe(1);
    expect(tiny.estimate.within_free_starter_credits).toBe(true);

    const large = estimateModelCost(
      SAMPLE_PRICING,
      {
        model: "gemini-4-neon",
        input_tokens: 100_000,
        output_tokens: 20_000,
        cache_read_tokens: 200_000,
      },
      links
    );
    expect(large.ok).toBe(true);
    if (!large.ok) return;
    // 0.1 * 300 + 0.02 * 1500 + 0.2 * 15 = 30 + 30 + 3 = 63 credits
    expect(large.estimate.estimated_credits_max).toBe(63);
    expect(large.estimate.estimated_cny_max).toBe(0.63);
    expect(large.estimate.within_free_starter_credits).toBe(true);
  });

  it("returns structured errors with available options for unknown models or invalid specs", () => {
    const unknown = estimateModelCost(
      SAMPLE_PRICING,
      { model: "does-not-exist" },
      links
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.available_models).toContain("seedance-2.6-flash");
    }

    const badRes = estimateModelCost(
      SAMPLE_PRICING,
      { model: "seedance-2.6-flash", resolution: "8k", duration: 4 },
      links
    );
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.available_options).toEqual(["480p", "720p"]);
    }
  });

  it("picks representative starter-friendly highlights across all 4 modalities with UTM URLs", () => {
    const highlights = pickStarterHighlights(SAMPLE_PRICING, links);
    const modalities = new Set(highlights.map((h) => h.modality));
    expect(modalities).toEqual(new Set(["video", "image", "audio", "llm"]));
    expect(highlights.every((h) => h.credits <= 100)).toBe(true);
    expect(
      highlights.every((h) =>
        h.model_url.includes("utm_source=mcp&utm_medium=npm")
      )
    ).toBe(true);
  });
});
