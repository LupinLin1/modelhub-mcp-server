import { z } from "zod";

export const MediaTypeSchema = z.enum(["video", "image", "audio", "llm"]);
export type MediaType = z.infer<typeof MediaTypeSchema>;

export const CurrencyPackageSchema = z
  .object({
    amount: z.number(),
    credits: z.number(),
  })
  .passthrough();

export const CurrencyRegionSchema = z
  .object({
    currency: z.string(),
    symbol: z.string(),
    credits_per_unit: z.number(),
    unit_per_credit: z.number(),
    tax_exclusive: z.boolean().optional(),
    note: z.string(),
    packages: z.array(CurrencyPackageSchema),
  })
  .passthrough();

export const FreeStarterCreditsSchema = z
  .object({
    credits: z.number(),
    email_signup_credits: z.number().optional(),
    google_signup_credits: z.number().optional(),
    cny_equivalent: z.number(),
    usd_equivalent: z.number(),
    never_expires: z.boolean(),
    note: z.string(),
  })
  .passthrough();

export const MonthlyDiscountTierSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    min_monthly_credits: z.number(),
    max_monthly_credits: z.number().nullable(),
    discount_rate: z.number(),
    discount_percent: z.number(),
  })
  .passthrough();

export const MonthlyTieredDiscountsSchema = z
  .object({
    period: z.string(),
    timezone: z.string(),
    applies_to: z.array(z.string()),
    note: z.string(),
    tiers: z.array(MonthlyDiscountTierSchema),
  })
  .passthrough();

export const LlmBillingMetaSchema = z
  .object({
    unit: z.string(),
    credits_per_cny: z.number(),
    formula: z.string(),
    note: z.string(),
  })
  .passthrough();

export const VideoPriceTierSchema = z
  .object({
    spec: z.string(),
    resolution: z.string(),
    credits_min: z.number(),
    credits_max: z.number(),
    cny_min: z.number(),
    cny_max: z.number(),
    usd_min: z.number(),
    usd_max: z.number(),
  })
  .passthrough();

export const ImagePriceTierSchema = z
  .object({
    spec: z.string(),
    resolution: z.string(),
    quality: z.string().optional(),
    credits: z.number(),
    cny: z.number(),
    usd: z.number(),
  })
  .passthrough();

export const AudioPriceTierSchema = z
  .object({
    spec: z.string(),
    mode: z.string(),
    credits: z.number(),
    cny: z.number(),
    usd: z.number(),
  })
  .passthrough();

export const TokenRateTableSchema = z
  .object({
    input: z.number(),
    output: z.number(),
    cache_read: z.number(),
    cache_write: z.number(),
  })
  .passthrough();

export const VideoPricingDetailSchema = z
  .object({
    kind: z.literal("per_second"),
    unit: z.string(),
    tiers: z.array(VideoPriceTierSchema),
  })
  .passthrough();

export const ImagePricingDetailSchema = z
  .object({
    kind: z.literal("per_image"),
    unit: z.string(),
    tiers: z.array(ImagePriceTierSchema),
  })
  .passthrough();

export const AudioPricingDetailSchema = z
  .object({
    kind: z.literal("per_second_by_mode"),
    unit: z.string(),
    tiers: z.array(AudioPriceTierSchema),
  })
  .passthrough();

export const LlmPricingDetailSchema = z
  .object({
    kind: z.literal("per_million_tokens"),
    unit: z.string(),
    pricing_mode: z.string().optional(),
    multiplier: z.number().optional(),
    formula: z.string().optional(),
    official_price_usd_per_1m: TokenRateTableSchema.optional(),
    credits_per_1m: TokenRateTableSchema,
    cny_per_1m: TokenRateTableSchema,
    usd_per_1m: TokenRateTableSchema,
    min_reserve_credits: z.number().optional(),
  })
  .passthrough();

export const ModelPricingDetailSchema = z.discriminatedUnion("kind", [
  VideoPricingDetailSchema,
  ImagePricingDetailSchema,
  AudioPricingDetailSchema,
  LlmPricingDetailSchema,
]);

export const VideoSpecsSchema = z
  .object({
    resolutions: z.array(z.string()).optional(),
    durations: z.array(z.number()).optional(),
    min_duration: z.number().optional(),
    max_duration: z.number().optional(),
    ratios: z.array(z.string()).optional(),
    modes: z.array(z.string()).optional(),
    supports_generate_audio: z.boolean().optional(),
  })
  .passthrough();

export const ImageSpecsSchema = z
  .object({
    resolutions: z.array(z.string()).optional(),
    qualities: z.array(z.string()).optional(),
    ratios: z.array(z.string()).optional(),
    max_output_count: z.number().optional(),
    supports_reference_image: z.boolean().optional(),
  })
  .passthrough();

export const AudioSpecsSchema = z
  .object({
    modes: z.array(z.string()).optional(),
    max_duration_seconds: z.number().optional(),
    translation_language_count: z.number().optional(),
    max_separation_tracks: z.number().optional(),
    output_formats: z.array(z.string()).optional(),
  })
  .passthrough();

export const LlmSpecsSchema = z
  .object({
    family: z.string().optional(),
    context_window: z.number().optional(),
    max_output_tokens: z.number().optional(),
    reasoning_efforts: z.array(z.string()).optional(),
    protocols: z.array(z.string()).optional(),
    supports_streaming: z.boolean().optional(),
    supports_vision: z.boolean().optional(),
    supports_tool_use: z.boolean().optional(),
    supports_prompt_cache: z.boolean().optional(),
  })
  .passthrough();

export const PricingModelSchema = z
  .object({
    slug: z.string(),
    name: z.string(),
    modality: MediaTypeSchema,
    unit: z.string(),
    model_url: z.string(),
    allow_free_trial: z.boolean().default(true),
    pricing: ModelPricingDetailSchema,
    specs: z.record(z.unknown()).default({}),
  })
  .passthrough();

export const PricingResponseSchema = z
  .object({
    schema_version: z.string(),
    service: z.string(),
    updated_at: z.string(),
    pricing_page_url: z.string(),
    catalog_endpoint: z.string(),
    currency: z
      .object({
        credit_unit: z.string(),
        zh_cn: CurrencyRegionSchema,
        international: CurrencyRegionSchema,
      })
      .passthrough(),
    free_starter_credits: FreeStarterCreditsSchema,
    monthly_tiered_discounts: MonthlyTieredDiscountsSchema,
    llm_billing: LlmBillingMetaSchema.optional(),
    counts: z
      .object({
        total: z.number(),
        video: z.number(),
        image: z.number(),
        audio: z.number(),
        llm: z.number().optional(),
      })
      .passthrough(),
    models: z.array(PricingModelSchema),
  })
  .passthrough();

export const CatalogParameterSchema = z
  .object({
    name: z.string(),
    type: z.string(),
    required: z.boolean().optional(),
    default: z.unknown().optional(),
    accepted_values: z.array(z.unknown()).optional(),
    description: z.string().optional(),
  })
  .passthrough();

export const CatalogModelSchema = z
  .object({
    id: z.string(),
    object: z.string().optional(),
    owned_by: z.string().optional(),
    display_name: z.string().optional(),
    media_type: MediaTypeSchema,
    provider: z.string().optional(),
    highlights: z.array(z.string()).optional(),
    pricing: z.record(z.unknown()).optional(),
    parameters: z.array(CatalogParameterSchema).optional(),
    description: z.string().optional(),
  })
  .passthrough();

export const ModelsCatalogResponseSchema = z
  .object({
    data: z.array(CatalogModelSchema),
  })
  .passthrough();

export type PricingResponse = z.infer<typeof PricingResponseSchema>;
export type PricingModel = z.infer<typeof PricingModelSchema>;
export type ModelPricingDetail = z.infer<typeof ModelPricingDetailSchema>;
export type VideoPriceTier = z.infer<typeof VideoPriceTierSchema>;
export type ImagePriceTier = z.infer<typeof ImagePriceTierSchema>;
export type AudioPriceTier = z.infer<typeof AudioPriceTierSchema>;
export type CatalogModel = z.infer<typeof CatalogModelSchema>;
export type ModelsCatalogResponse = z.infer<typeof ModelsCatalogResponseSchema>;
