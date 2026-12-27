import { type ModelHubLinks, withUtm } from "./config.js";
import {
  type AudioPriceTier,
  type CatalogModel,
  type ImagePriceTier,
  type MediaType,
  type ModelsCatalogResponse,
  type PricingModel,
  type PricingResponse,
  type VideoPriceTier,
} from "./schemas.js";

export interface StarterEligibility {
  readonly starter_friendly: boolean;
  readonly allow_free_trial: boolean;
  readonly free_starter_credits: number;
  readonly min_runnable_credits: number;
  readonly min_runnable_cny: number;
  readonly min_runnable_usd: number;
  readonly min_runnable_spec: string;
  readonly max_runs_on_free_credits: number;
  readonly reason: string;
}

export interface MergedModelSummary {
  readonly id: string;
  readonly name: string;
  readonly display_name: string;
  readonly media_type: MediaType;
  readonly unit: string;
  readonly allow_free_trial: boolean;
  readonly starter_eligibility: StarterEligibility;
  readonly pricing: PricingModel["pricing"];
  readonly specs: Record<string, unknown>;
  readonly highlights: readonly string[];
  readonly description: string | undefined;
  readonly model_url: string;
}

export interface EstimateCostInput {
  readonly model: string;
  readonly resolution?: string | undefined;
  readonly duration?: number | undefined;
  readonly quality?: string | undefined;
  readonly n?: number | undefined;
  readonly mode?: string | undefined;
  readonly has_video_reference?: boolean | undefined;
  readonly input_tokens?: number | undefined;
  readonly output_tokens?: number | undefined;
  readonly cache_read_tokens?: number | undefined;
  readonly cache_write_tokens?: number | undefined;
}

export interface CostEstimate {
  readonly model: string;
  readonly name: string;
  readonly modality: MediaType;
  readonly unit: string;
  readonly parameters_used: Record<string, unknown>;
  readonly matched_tier: string;
  readonly estimated_credits_min: number;
  readonly estimated_credits_max: number;
  readonly estimated_cny_min: number;
  readonly estimated_cny_max: number;
  readonly estimated_usd_min: number;
  readonly estimated_usd_max: number;
  readonly free_starter_credits: number;
  readonly allow_free_trial: boolean;
  readonly within_free_starter_credits: boolean;
  readonly remaining_free_credits_after: number | null;
  readonly starter_note: string;
  readonly warnings: readonly string[];
  readonly links: {
    readonly model_page: string;
    readonly pricing: string;
    readonly register: string;
    readonly pricing_calculator: string;
  };
}

export type EstimateCostResult =
  | { readonly ok: true; readonly estimate: CostEstimate }
  | {
      readonly ok: false;
      readonly error: string;
      readonly available_models?: readonly string[];
      readonly available_options?: readonly string[];
    };

export interface StarterHighlightItem {
  readonly model: string;
  readonly name: string;
  readonly modality: MediaType;
  readonly starter_spec: string;
  readonly credits: number;
  readonly cny: number;
  readonly usd: number;
  readonly runs_in_100_free_credits: number;
  readonly model_url: string;
}

const IMAGE_RESOLUTION_ALIASES: Readonly<Record<string, string>> = {
  "1080p": "1k",
  "1440p": "2k",
  "2160p": "4k",
  "4320p": "8k",
};

export function roundMoney(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function creditsToCny(credits: number, pricing: PricingResponse): number {
  const rate =
    pricing.currency.zh_cn.credits_per_unit > 0
      ? 1 / pricing.currency.zh_cn.credits_per_unit
      : pricing.currency.zh_cn.unit_per_credit;
  return roundMoney(credits * rate, 4);
}

export function creditsToUsd(credits: number, pricing: PricingResponse): number {
  const rate =
    pricing.currency.international.credits_per_unit > 0
      ? 1 / pricing.currency.international.credits_per_unit
      : pricing.currency.international.unit_per_credit;
  return roundMoney(credits * rate, 6);
}

function normalizeResolution(
  raw: string | undefined,
  modality: MediaType
): string | undefined {
  if (!raw) {
    return undefined;
  }
  const lower = raw.trim().toLowerCase();
  if (modality === "image" && lower in IMAGE_RESOLUTION_ALIASES) {
    return IMAGE_RESOLUTION_ALIASES[lower];
  }
  return lower;
}

function getNumberSpec(
  specs: Record<string, unknown>,
  key: string,
  fallback: number
): number {
  const value = specs[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function computeStarterEligibility(
  model: PricingModel,
  pricingData: PricingResponse
): StarterEligibility {
  const freeCredits = pricingData.free_starter_credits.credits;
  const allowFreeTrial = model.allow_free_trial;

  switch (model.pricing.kind) {
    case "per_second": {
      const minDuration = getNumberSpec(model.specs, "min_duration", 4);
      const cheapest = model.pricing.tiers.reduce<VideoPriceTier | undefined>(
        (best, tier) => (!best || tier.credits_min < best.credits_min ? tier : best),
        undefined
      );
      if (!cheapest) {
        return {
          starter_friendly: false,
          allow_free_trial: allowFreeTrial,
          free_starter_credits: freeCredits,
          min_runnable_credits: 0,
          min_runnable_cny: 0,
          min_runnable_usd: 0,
          min_runnable_spec: "unknown",
          max_runs_on_free_credits: 0,
          reason: "No pricing tiers available.",
        };
      }
      const minCost = roundMoney(cheapest.credits_min * minDuration, 4);
      const fits = allowFreeTrial && minCost <= freeCredits;
      const maxRuns = fits && minCost > 0 ? Math.floor(freeCredits / minCost) : 0;
      const maxSeconds =
        fits && cheapest.credits_min > 0
          ? Math.floor(freeCredits / cheapest.credits_min)
          : 0;
      const reason = !allowFreeTrial
        ? `Requires top-up (not eligible for free starter credits; minimum ${minDuration}s at ${cheapest.resolution} is ${minCost} credits).`
        : fits
          ? `Runnable on ${freeCredits} free starter credits (${cheapest.resolution} ${minDuration}s = ${minCost} credits; up to ${maxSeconds}s total).`
          : `Minimum ${minDuration}s clip at ${cheapest.resolution} costs ${minCost} credits, exceeding ${freeCredits} free starter credits.`;

      return {
        starter_friendly: fits,
        allow_free_trial: allowFreeTrial,
        free_starter_credits: freeCredits,
        min_runnable_credits: minCost,
        min_runnable_cny: creditsToCny(minCost, pricingData),
        min_runnable_usd: creditsToUsd(minCost, pricingData),
        min_runnable_spec: `${cheapest.resolution} / ${minDuration}s`,
        max_runs_on_free_credits: maxRuns,
        reason,
      };
    }

    case "per_image": {
      const cheapest = model.pricing.tiers.reduce<ImagePriceTier | undefined>(
        (best, tier) => (!best || tier.credits < best.credits ? tier : best),
        undefined
      );
      if (!cheapest) {
        return {
          starter_friendly: false,
          allow_free_trial: allowFreeTrial,
          free_starter_credits: freeCredits,
          min_runnable_credits: 0,
          min_runnable_cny: 0,
          min_runnable_usd: 0,
          min_runnable_spec: "unknown",
          max_runs_on_free_credits: 0,
          reason: "No pricing tiers available.",
        };
      }
      const minCost = cheapest.credits;
      const fits = allowFreeTrial && minCost <= freeCredits;
      const maxRuns = fits && minCost > 0 ? Math.floor(freeCredits / minCost) : 0;
      const reason = !allowFreeTrial
        ? `Requires top-up (not eligible for free starter credits).`
        : fits
          ? `Runnable on ${freeCredits} free starter credits (${cheapest.spec} = ${minCost} credits/image; up to ${maxRuns} images).`
          : `Cheapest tier (${cheapest.spec}) costs ${minCost} credits, exceeding ${freeCredits} free starter credits.`;

      return {
        starter_friendly: fits,
        allow_free_trial: allowFreeTrial,
        free_starter_credits: freeCredits,
        min_runnable_credits: minCost,
        min_runnable_cny: cheapest.cny,
        min_runnable_usd: cheapest.usd,
        min_runnable_spec: cheapest.spec,
        max_runs_on_free_credits: maxRuns,
        reason,
      };
    }

    case "per_second_by_mode": {
      const cheapest = model.pricing.tiers.reduce<AudioPriceTier | undefined>(
        (best, tier) => (!best || tier.credits < best.credits ? tier : best),
        undefined
      );
      if (!cheapest) {
        return {
          starter_friendly: false,
          allow_free_trial: allowFreeTrial,
          free_starter_credits: freeCredits,
          min_runnable_credits: 0,
          min_runnable_cny: 0,
          min_runnable_usd: 0,
          min_runnable_spec: "unknown",
          max_runs_on_free_credits: 0,
          reason: "No pricing tiers available.",
        };
      }
      const sampleDuration = 10;
      const sampleCost = roundMoney(cheapest.credits * sampleDuration, 4);
      const fits = allowFreeTrial && sampleCost <= freeCredits;
      const maxSeconds =
        fits && cheapest.credits > 0 ? Math.floor(freeCredits / cheapest.credits) : 0;
      const maxRuns = fits && sampleCost > 0 ? Math.floor(freeCredits / sampleCost) : 0;
      const reason = !allowFreeTrial
        ? `Requires top-up (not eligible for free starter credits).`
        : fits
          ? `Runnable on ${freeCredits} free starter credits (${cheapest.mode} = ${cheapest.credits} credits/s; up to ${maxSeconds}s).`
          : `Exceeds ${freeCredits} free starter credits.`;

      return {
        starter_friendly: fits,
        allow_free_trial: allowFreeTrial,
        free_starter_credits: freeCredits,
        min_runnable_credits: sampleCost,
        min_runnable_cny: creditsToCny(sampleCost, pricingData),
        min_runnable_usd: creditsToUsd(sampleCost, pricingData),
        min_runnable_spec: `${cheapest.mode} / ${sampleDuration}s`,
        max_runs_on_free_credits: maxRuns,
        reason,
      };
    }

    case "per_million_tokens": {
      const minReserve = model.pricing.min_reserve_credits ?? 1;
      const fits = allowFreeTrial && minReserve <= freeCredits;
      const maxRuns = fits && minReserve > 0 ? Math.floor(freeCredits / minReserve) : 0;
      const reason = !allowFreeTrial
        ? `Requires top-up (not eligible for free starter credits).`
        : fits
          ? `Runnable on ${freeCredits} free starter credits (${model.pricing.credits_per_1m.input} cr/1M input, ${model.pricing.credits_per_1m.output} cr/1M output; min reserve ${minReserve} cr).`
          : `Minimum reserve (${minReserve} credits) exceeds ${freeCredits} free starter credits.`;

      return {
        starter_friendly: fits,
        allow_free_trial: allowFreeTrial,
        free_starter_credits: freeCredits,
        min_runnable_credits: minReserve,
        min_runnable_cny: creditsToCny(minReserve, pricingData),
        min_runnable_usd: creditsToUsd(minReserve, pricingData),
        min_runnable_spec: `min reserve (${minReserve} cr)`,
        max_runs_on_free_credits: maxRuns,
        reason,
      };
    }

    default: {
      const _exhaustive: never = model.pricing;
      return _exhaustive;
    }
  }
}

export function mergeCatalogWithPricing(
  catalog: ModelsCatalogResponse,
  pricingData: PricingResponse,
  links: ModelHubLinks
): MergedModelSummary[] {
  const catalogById = new Map<string, CatalogModel>();
  for (const item of catalog.data) {
    catalogById.set(item.id, item);
  }

  return pricingData.models.map((pm) => {
    const cat = catalogById.get(pm.slug);
    const starter = computeStarterEligibility(pm, pricingData);
    return {
      id: pm.slug,
      name: pm.name,
      display_name: cat?.display_name ?? pm.name,
      media_type: pm.modality,
      unit: pm.unit,
      allow_free_trial: pm.allow_free_trial,
      starter_eligibility: starter,
      pricing: pm.pricing,
      specs: pm.specs,
      highlights: cat?.highlights ?? [],
      description: cat?.description,
      model_url: withUtm(pm.model_url || links.modelPage(pm.slug), "npm"),
    };
  });
}

export function estimateModelCost(
  pricingData: PricingResponse,
  input: EstimateCostInput,
  links: ModelHubLinks
): EstimateCostResult {
  const normalizedSlug = input.model.trim().toLowerCase();
  const model = pricingData.models.find(
    (m) => m.slug.toLowerCase() === normalizedSlug
  );

  if (!model) {
    return {
      ok: false,
      error: `Model "${input.model}" was not found in ModelHub's live catalog.`,
      available_models: pricingData.models.map((m) => m.slug),
    };
  }

  const freeCredits = pricingData.free_starter_credits.credits;
  const warnings: string[] = [];
  const modelLinks = {
    model_page: withUtm(model.model_url || links.modelPage(model.slug), "npm"),
    pricing: links.pricing,
    register: links.register,
    pricing_calculator: links.pricingCalculator,
  };

  switch (model.pricing.kind) {
    case "per_second": {
      const minDur = getNumberSpec(model.specs, "min_duration", 4);
      const maxDur = getNumberSpec(model.specs, "max_duration", 30);
      const duration = input.duration ?? minDur;
      if (!Number.isFinite(duration) || duration <= 0) {
        return {
          ok: false,
          error: `Duration must be a positive number of seconds (supported range for ${model.slug}: ${minDur}-${maxDur}s).`,
        };
      }
      if (duration < minDur || duration > maxDur) {
        warnings.push(
          `Requested duration ${duration}s is outside ${model.slug}'s published range (${minDur}-${maxDur}s).`
        );
      }

      const requestedRes = normalizeResolution(input.resolution, "video");
      let tier: VideoPriceTier | undefined;
      if (requestedRes) {
        tier = model.pricing.tiers.find(
          (t) =>
            t.resolution.toLowerCase() === requestedRes ||
            t.spec.toLowerCase() === requestedRes
        );
        if (!tier) {
          return {
            ok: false,
            error: `Resolution "${input.resolution}" is not supported for ${model.slug}.`,
            available_options: model.pricing.tiers.map((t) => t.resolution),
          };
        }
      } else {
        tier = model.pricing.tiers[0];
        if (!tier) {
          return { ok: false, error: `No pricing tiers found for ${model.slug}.` };
        }
        warnings.push(
          `No resolution provided; defaulted to ${tier.resolution}.`
        );
      }

      const creditsMin = roundMoney(tier.credits_min * duration, 4);
      const creditsMax = roundMoney(tier.credits_max * duration, 4);
      const cnyMin = roundMoney(tier.cny_min * duration, 4);
      const cnyMax = roundMoney(tier.cny_max * duration, 4);
      const usdMin = roundMoney(tier.usd_min * duration, 6);
      const usdMax = roundMoney(tier.usd_max * duration, 6);
      const withinFree = model.allow_free_trial && creditsMax <= freeCredits;
      const remaining = withinFree ? roundMoney(freeCredits - creditsMax, 4) : null;

      const starterNote = !model.allow_free_trial
        ? `${model.name} requires a top-up and is not enabled for free starter credits.`
        : withinFree
          ? `Yes — runs within the ${freeCredits} free starter credits (${remaining} credits remaining after this job).`
          : `No — estimated ${creditsMax} credits exceeds the ${freeCredits} free starter credits. Lower resolution/duration or top up credits.`;

      return {
        ok: true,
        estimate: {
          model: model.slug,
          name: model.name,
          modality: model.modality,
          unit: model.unit,
          parameters_used: {
            resolution: tier.resolution,
            duration_seconds: duration,
          },
          matched_tier: tier.spec,
          estimated_credits_min: creditsMin,
          estimated_credits_max: creditsMax,
          estimated_cny_min: cnyMin,
          estimated_cny_max: cnyMax,
          estimated_usd_min: usdMin,
          estimated_usd_max: usdMax,
          free_starter_credits: freeCredits,
          allow_free_trial: model.allow_free_trial,
          within_free_starter_credits: withinFree,
          remaining_free_credits_after: remaining,
          starter_note: starterNote,
          warnings,
          links: modelLinks,
        },
      };
    }

    case "per_image": {
      const count = input.n ?? 1;
      if (!Number.isInteger(count) || count < 1) {
        return {
          ok: false,
          error: `Image count "n" must be a positive integer (received ${String(count)}).`,
        };
      }
      const maxCount = getNumberSpec(model.specs, "max_output_count", 8);
      if (count > maxCount) {
        warnings.push(
          `Requested n=${count} exceeds single-request max_output_count (${maxCount}) for ${model.slug}; multiple requests will be needed.`
        );
      }

      const requestedRes = normalizeResolution(input.resolution, "image");
      const requestedQuality = input.quality?.trim().toLowerCase();

      const matchingResTiers = requestedRes
        ? model.pricing.tiers.filter(
            (t) =>
              t.resolution.toLowerCase() === requestedRes ||
              t.spec.toLowerCase() === requestedRes
          )
        : model.pricing.tiers;

      if (requestedRes && matchingResTiers.length === 0) {
        const distinctRes = [...new Set(model.pricing.tiers.map((t) => t.resolution))];
        return {
          ok: false,
          error: `Resolution "${input.resolution}" is not supported for ${model.slug}.`,
          available_options: distinctRes,
        };
      }

      let tier: ImagePriceTier | undefined;
      if (requestedQuality) {
        tier = matchingResTiers.find(
          (t) => (t.quality ?? "default").toLowerCase() === requestedQuality
        );
        if (!tier) {
          const availableSpecs = matchingResTiers.map((t) => t.spec);
          return {
            ok: false,
            error: `Quality "${input.quality}" is not supported for ${model.slug}${requestedRes ? ` at ${requestedRes}` : ""}.`,
            available_options: availableSpecs,
          };
        }
      } else {
        tier =
          matchingResTiers.find((t) => t.quality === "medium") ??
          matchingResTiers.find((t) => t.quality === "default") ??
          matchingResTiers[0];
        if (!tier) {
          return { ok: false, error: `No pricing tiers found for ${model.slug}.` };
        }
        if (!requestedRes || !requestedQuality) {
          warnings.push(`Defaulted unspecified image tier to "${tier.spec}".`);
        }
      }

      const credits = roundMoney(tier.credits * count, 4);
      const cny = roundMoney(tier.cny * count, 4);
      const usd = roundMoney(tier.usd * count, 6);
      const withinFree = model.allow_free_trial && credits <= freeCredits;
      const remaining = withinFree ? roundMoney(freeCredits - credits, 4) : null;

      const starterNote = !model.allow_free_trial
        ? `${model.name} requires a top-up and is not enabled for free starter credits.`
        : withinFree
          ? `Yes — runs within the ${freeCredits} free starter credits (${remaining} credits remaining after ${count} image${count > 1 ? "s" : ""}).`
          : `No — estimated ${credits} credits exceeds the ${freeCredits} free starter credits. Reduce image count/resolution/quality or top up credits.`;

      return {
        ok: true,
        estimate: {
          model: model.slug,
          name: model.name,
          modality: model.modality,
          unit: model.unit,
          parameters_used: {
            resolution: tier.resolution,
            quality: tier.quality ?? "default",
            n: count,
          },
          matched_tier: tier.spec,
          estimated_credits_min: credits,
          estimated_credits_max: credits,
          estimated_cny_min: cny,
          estimated_cny_max: cny,
          estimated_usd_min: usd,
          estimated_usd_max: usd,
          free_starter_credits: freeCredits,
          allow_free_trial: model.allow_free_trial,
          within_free_starter_credits: withinFree,
          remaining_free_credits_after: remaining,
          starter_note: starterNote,
          warnings,
          links: modelLinks,
        },
      };
    }

    case "per_second_by_mode": {
      const duration = input.duration ?? 15;
      const maxDur = getNumberSpec(model.specs, "max_duration_seconds", 360);
      if (!Number.isFinite(duration) || duration <= 0) {
        return {
          ok: false,
          error: `Duration must be a positive number of seconds (max ${maxDur}s for ${model.slug}).`,
        };
      }
      if (duration > maxDur) {
        warnings.push(
          `Requested duration ${duration}s exceeds ${model.slug}'s max duration (${maxDur}s).`
        );
      }

      let requestedMode = input.mode?.trim().toLowerCase();
      if (requestedMode === "omni_dubbing") {
        requestedMode = input.has_video_reference
          ? "omni_dubbing_video"
          : "omni_dubbing_audio";
        warnings.push(
          `Mapped mode "omni_dubbing" to billing tier "${requestedMode}" (${input.has_video_reference ? "with" : "without"} video reference).`
        );
      }

      let tier: AudioPriceTier | undefined;
      if (requestedMode) {
        tier = model.pricing.tiers.find(
          (t) =>
            t.mode.toLowerCase() === requestedMode ||
            t.spec.toLowerCase() === requestedMode
        );
        if (!tier) {
          return {
            ok: false,
            error: `Audio mode "${input.mode}" is not supported for ${model.slug}.`,
            available_options: model.pricing.tiers.map((t) => t.mode),
          };
        }
      } else {
        tier =
          model.pricing.tiers.find((t) => t.mode === "tts") ??
          model.pricing.tiers[0];
        if (!tier) {
          return { ok: false, error: `No pricing tiers found for ${model.slug}.` };
        }
        warnings.push(`No audio mode provided; defaulted to "${tier.mode}".`);
      }

      const credits = roundMoney(tier.credits * duration, 4);
      const cny = roundMoney(tier.cny * duration, 4);
      const usd = roundMoney(tier.usd * duration, 6);
      const withinFree = model.allow_free_trial && credits <= freeCredits;
      const remaining = withinFree ? roundMoney(freeCredits - credits, 4) : null;

      const starterNote = !model.allow_free_trial
        ? `${model.name} requires a top-up and is not enabled for free starter credits.`
        : withinFree
          ? `Yes — runs within the ${freeCredits} free starter credits (${remaining} credits remaining; unused pre-reserved duration is auto-refunded).`
          : `No — estimated ${credits} credits exceeds the ${freeCredits} free starter credits.`;

      return {
        ok: true,
        estimate: {
          model: model.slug,
          name: model.name,
          modality: model.modality,
          unit: model.unit,
          parameters_used: {
            mode: tier.mode,
            duration_seconds: duration,
          },
          matched_tier: tier.spec,
          estimated_credits_min: credits,
          estimated_credits_max: credits,
          estimated_cny_min: cny,
          estimated_cny_max: cny,
          estimated_usd_min: usd,
          estimated_usd_max: usd,
          free_starter_credits: freeCredits,
          allow_free_trial: model.allow_free_trial,
          within_free_starter_credits: withinFree,
          remaining_free_credits_after: remaining,
          starter_note: starterNote,
          warnings,
          links: modelLinks,
        },
      };
    }

    case "per_million_tokens": {
      const noTokenArgs =
        input.input_tokens === undefined &&
        input.output_tokens === undefined &&
        input.cache_read_tokens === undefined &&
        input.cache_write_tokens === undefined;
      const inputTokens = input.input_tokens ?? (noTokenArgs ? 10_000 : 0);
      const outputTokens = input.output_tokens ?? (noTokenArgs ? 2_000 : 0);
      const cacheReadTokens = input.cache_read_tokens ?? 0;
      const cacheWriteTokens = input.cache_write_tokens ?? 0;

      if (noTokenArgs) {
        warnings.push(
          "No token counts provided; estimated with sample 10,000 input + 2,000 output tokens."
        );
      }

      if (
        inputTokens < 0 ||
        outputTokens < 0 ||
        cacheReadTokens < 0 ||
        cacheWriteTokens < 0
      ) {
        return {
          ok: false,
          error: "Token counts must be non-negative integers.",
        };
      }

      const rates = model.pricing.credits_per_1m;
      const rawCredits =
        (inputTokens / 1_000_000) * rates.input +
        (outputTokens / 1_000_000) * rates.output +
        (cacheReadTokens / 1_000_000) * rates.cache_read +
        (cacheWriteTokens / 1_000_000) * rates.cache_write;

      const totalTokens =
        inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
      const billableCredits =
        totalTokens > 0 ? Math.max(1, roundMoney(rawCredits, 4)) : 0;
      if (totalTokens > 0 && rawCredits < 1) {
        warnings.push(
          `Raw token cost (${roundMoney(rawCredits, 4)} credits) is below the 1-credit minimum per billable LLM request; billed as 1 credit.`
        );
      }

      const cny = creditsToCny(billableCredits, pricingData);
      const usd = creditsToUsd(billableCredits, pricingData);
      const minReserve = model.pricing.min_reserve_credits ?? 1;
      const requiredCredits = Math.max(billableCredits, minReserve);
      const withinFree = model.allow_free_trial && requiredCredits <= freeCredits;
      const remaining = withinFree
        ? roundMoney(freeCredits - billableCredits, 4)
        : null;

      const starterNote = !model.allow_free_trial
        ? `${model.name} requires a top-up and is not enabled for free starter credits.`
        : withinFree
          ? `Yes — runs within the ${freeCredits} free starter credits (est. ${billableCredits} credits; min reserve ${minReserve} credits).`
          : `No — estimated ${billableCredits} credits (min reserve ${minReserve}) exceeds the ${freeCredits} free starter credits.`;

      return {
        ok: true,
        estimate: {
          model: model.slug,
          name: model.name,
          modality: model.modality,
          unit: model.unit,
          parameters_used: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cache_read_tokens: cacheReadTokens,
            cache_write_tokens: cacheWriteTokens,
            min_reserve_credits: minReserve,
          },
          matched_tier: "per_million_tokens",
          estimated_credits_min: billableCredits,
          estimated_credits_max: billableCredits,
          estimated_cny_min: cny,
          estimated_cny_max: cny,
          estimated_usd_min: usd,
          estimated_usd_max: usd,
          free_starter_credits: freeCredits,
          allow_free_trial: model.allow_free_trial,
          within_free_starter_credits: withinFree,
          remaining_free_credits_after: remaining,
          starter_note: starterNote,
          warnings,
          links: modelLinks,
        },
      };
    }

    default: {
      const _exhaustive: never = model.pricing;
      return _exhaustive;
    }
  }
}

export function pickStarterHighlights(
  pricingData: PricingResponse,
  links: ModelHubLinks
): StarterHighlightItem[] {
  const freeCredits = pricingData.free_starter_credits.credits;
  const preferredOrder: readonly string[] = [
    "seedance-2.6-flash",
    "seedance-2.0-mini",
    "gpt-image-2",
    "seedream-5.5",
    "seed-audio-1.5",
    "gemini-4-neon",
    "claude-sonnet-5-5",
  ];

  const bySlug = new Map(pricingData.models.map((m) => [m.slug, m]));
  const ordered: PricingModel[] = [];
  for (const slug of preferredOrder) {
    const found = bySlug.get(slug);
    if (found) {
      ordered.push(found);
    }
  }
  for (const model of pricingData.models) {
    if (!ordered.includes(model)) {
      ordered.push(model);
    }
  }

  const highlights: StarterHighlightItem[] = [];
  const countsByModality: Record<MediaType, number> = {
    video: 0,
    image: 0,
    audio: 0,
    llm: 0,
  };
  const limits: Record<MediaType, number> = {
    video: 2,
    image: 2,
    audio: 1,
    llm: 2,
  };

  for (const model of ordered) {
    if (countsByModality[model.modality] >= limits[model.modality]) {
      continue;
    }
    const eligibility = computeStarterEligibility(model, pricingData);
    if (!eligibility.starter_friendly) {
      continue;
    }
    countsByModality[model.modality] += 1;
    highlights.push({
      model: model.slug,
      name: model.name,
      modality: model.modality,
      starter_spec: eligibility.min_runnable_spec,
      credits: eligibility.min_runnable_credits,
      cny: eligibility.min_runnable_cny,
      usd: eligibility.min_runnable_usd,
      runs_in_100_free_credits:
        eligibility.min_runnable_credits > 0
          ? Math.floor(freeCredits / eligibility.min_runnable_credits)
          : 0,
      model_url: withUtm(model.model_url || links.modelPage(model.slug), "npm"),
    });
  }

  return highlights;
}
