import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  extractTaskId,
  extractTaskStatus,
  isTerminalTaskStatus,
  ModelHubClient,
  type FetchLike,
  type JsonObject,
} from "./client.js";
import {
  buildModelHubLinks,
  loadConfig,
  withUtm,
  type ModelHubConfig,
} from "./config.js";
import { buildMissingApiKeyGuidance, formatApiError } from "./guidance.js";
import {
  computeStarterEligibility,
  estimateModelCost,
  mergeCatalogWithPricing,
} from "./pricing-logic.js";
import { MediaTypeSchema } from "./schemas.js";

export const SERVER_NAME = "@modelhub-cc/mcp-server";
export const SERVER_VERSION = "0.1.0";

export interface CreateModelHubServerOptions {
  readonly config?: Partial<ModelHubConfig> | undefined;
  readonly client?: ModelHubClient | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
}

function jsonToolResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function createModelHubServer(
  options: CreateModelHubServerOptions = {}
): { readonly server: McpServer; readonly client: ModelHubClient } {
  const envConfig = loadConfig();
  const baseUrl = options.config?.baseUrl ?? envConfig.baseUrl;
  const apiKey =
    options.config && "apiKey" in options.config
      ? options.config.apiKey
      : envConfig.apiKey;
  const cacheTtlMs = options.config?.cacheTtlMs ?? envConfig.cacheTtlMs;

  const client =
    options.client ??
    new ModelHubClient({
      apiKey,
      baseUrl,
      cacheTtlMs,
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl,
      now: options.now,
    });

  const links = buildModelHubLinks(client.baseUrl, "npm");

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  // ---------------------------------------------------------------------------
  // MCP Resources (zero-auth live JSON feeds)
  // ---------------------------------------------------------------------------

  server.registerResource(
    "modelhub-pricing",
    "modelhub://pricing",
    {
      title: "ModelHub Live Pricing",
      description:
        "Real-time unauthenticated ModelHub pricing JSON from /api/pricing (credits, CNY, USD, 100 free starter credits, monthly tiered discounts).",
      mimeType: "application/json",
    },
    async (uri) => {
      const pricing = await client.getPricing();
      const enriched = {
        ...pricing,
        pricing_page_url: withUtm(pricing.pricing_page_url, "npm"),
        register_url: links.register,
        quick_start_url: links.quickStart,
        models: pricing.models.map((m) => ({
          ...m,
          model_url: withUtm(m.model_url || links.modelPage(m.slug), "npm"),
        })),
      };
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(enriched, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    "modelhub-models",
    "modelhub://models",
    {
      title: "ModelHub Live Model Catalog",
      description:
        "Real-time unauthenticated ModelHub model catalog JSON from /v1/models (video, image, audio, and LLM models with parameters and capabilities).",
      mimeType: "application/json",
    },
    async (uri) => {
      const catalog = await client.getModels();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(catalog, null, 2),
          },
        ],
      };
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 1: list_models (no API key required)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_models",
    {
      title: "List ModelHub Models (No API Key Required)",
      description:
        "Fetch the live ModelHub model catalog (/v1/models + /api/pricing) without an API key. Filter by media_type (video|image|audio|llm) or starter_friendly (runnable within the 100 free starter credits).",
      inputSchema: {
        media_type: MediaTypeSchema.optional().describe(
          "Filter models by modality: video, image, audio, or llm."
        ),
        starter_friendly: z
          .boolean()
          .optional()
          .describe(
            "When true, return only models runnable within the 100 free starter credits; when false, return models requiring top-up."
          ),
        refresh: z
          .boolean()
          .optional()
          .describe("Bypass the 5-minute in-memory cache and fetch fresh data."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ media_type, starter_friendly, refresh }) => {
      try {
        const [catalog, pricing] = await Promise.all([
          client.getModels({ bypassCache: refresh }),
          client.getPricing({ bypassCache: refresh }),
        ]);

        let merged = mergeCatalogWithPricing(catalog, pricing, links);
        if (media_type !== undefined) {
          merged = merged.filter((m) => m.media_type === media_type);
        }
        if (starter_friendly !== undefined) {
          merged = merged.filter(
            (m) => m.starter_eligibility.starter_friendly === starter_friendly
          );
        }

        return jsonToolResult({
          service: pricing.service,
          updated_at: pricing.updated_at,
          authenticated: client.hasApiKey(),
          free_starter_credits: pricing.free_starter_credits,
          filters: {
            media_type: media_type ?? null,
            starter_friendly: starter_friendly ?? null,
          },
          count: merged.length,
          models: merged,
          links: {
            register: links.register,
            pricing: links.pricing,
            quick_start: links.quickStart,
            models: links.models,
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "list_models", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 2: get_pricing (no API key required)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "get_pricing",
    {
      title: "Get ModelHub Live Pricing (No API Key Required)",
      description:
        "Query live ModelHub pricing (/api/pricing) by model slug or media_type without an API key. Returns exact credit, CNY, and USD rates, 100 free starter credits eligibility, monthly tiered discounts, and prepaid recharge packages.",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional model slug (e.g. seedance-2.6-flash, seedance-2.0-mini, seedream-5.5, gpt-image-2, seed-audio-1.5, gemini-4-neon)."
          ),
        media_type: MediaTypeSchema.optional().describe(
          "Optional category filter when querying multiple models: video, image, audio, or llm."
        ),
        refresh: z
          .boolean()
          .optional()
          .describe("Bypass the 5-minute in-memory cache and fetch fresh data."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ model, media_type, refresh }) => {
      try {
        const pricing = await client.getPricing({ bypassCache: refresh });

        if (model) {
          const normalized = model.trim().toLowerCase();
          const found = pricing.models.find(
            (m) => m.slug.toLowerCase() === normalized
          );
          if (!found) {
            return jsonToolResult(
              {
                status: "not_found",
                error: `Model "${model}" was not found in ModelHub's live pricing catalog.`,
                available_models: pricing.models.map((m) => m.slug),
                links: {
                  pricing: links.pricing,
                  register: links.register,
                  quick_start: links.quickStart,
                },
              },
              true
            );
          }

          return jsonToolResult({
            service: pricing.service,
            updated_at: pricing.updated_at,
            model: {
              ...found,
              model_url: withUtm(
                found.model_url || links.modelPage(found.slug),
                "npm"
              ),
              starter_eligibility: computeStarterEligibility(found, pricing),
            },
            currency: pricing.currency,
            free_starter_credits: pricing.free_starter_credits,
            monthly_tiered_discounts: pricing.monthly_tiered_discounts,
            llm_billing: found.modality === "llm" ? pricing.llm_billing : undefined,
            links: {
              model_page: withUtm(
                found.model_url || links.modelPage(found.slug),
                "npm"
              ),
              pricing: links.pricing,
              register: links.register,
              quick_start: links.quickStart,
              pricing_calculator: links.pricingCalculator,
            },
          });
        }

        const filteredModels = (
          media_type
            ? pricing.models.filter((m) => m.modality === media_type)
            : pricing.models
        ).map((m) => ({
          ...m,
          model_url: withUtm(m.model_url || links.modelPage(m.slug), "npm"),
          starter_eligibility: computeStarterEligibility(m, pricing),
        }));

        return jsonToolResult({
          service: pricing.service,
          updated_at: pricing.updated_at,
          counts: pricing.counts,
          filter_media_type: media_type ?? null,
          currency: pricing.currency,
          free_starter_credits: pricing.free_starter_credits,
          monthly_tiered_discounts: pricing.monthly_tiered_discounts,
          llm_billing: pricing.llm_billing,
          models: filteredModels,
          links: {
            pricing: links.pricing,
            register: links.register,
            quick_start: links.quickStart,
            pricing_calculator: links.pricingCalculator,
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "get_pricing", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 3: estimate_cost (no API key required)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "estimate_cost",
    {
      title: "Estimate ModelHub Job Cost (No API Key Required)",
      description:
        "Estimate exact credits, CNY, and USD cost for a ModelHub video, image, audio, or LLM request using live /api/pricing data, and check whether it fits inside the 100 free starter credits.",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .describe("Target model slug (e.g. seedance-2.6-flash, seedream-5.5, gpt-image-2, seed-audio-1.5, gemini-4-neon)."),
        resolution: z
          .string()
          .optional()
          .describe("Video resolution (480p, 720p, 1080p, 2k, 4k) or image resolution (512p, 1k, 1.5k, 2k, 3k, 4k, 8k)."),
        duration: z
          .number()
          .positive()
          .optional()
          .describe("Duration in seconds for video or audio models."),
        quality: z
          .string()
          .optional()
          .describe("Image quality tier (e.g. low, medium, high, xhigh, max, default)."),
        n: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Number of images to generate (alias: image_count)."),
        image_count: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Alias for n: number of images to generate."),
        mode: z
          .string()
          .optional()
          .describe("Audio mode for seed-audio-1.5 (tts, omni_dubbing, omni_dubbing_audio, omni_dubbing_video, video_translation, audio_separation)."),
        has_video_reference: z
          .boolean()
          .optional()
          .describe("For seed-audio-1.5 omni_dubbing mode: set true if a reference video is attached."),
        input_tokens: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("LLM input token count."),
        output_tokens: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("LLM output token count."),
        cache_read_tokens: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("LLM prompt-cache read token count."),
        cache_write_tokens: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe("LLM prompt-cache write token count."),
        refresh: z
          .boolean()
          .optional()
          .describe("Bypass the 5-minute in-memory cache and fetch fresh pricing."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const pricing = await client.getPricing({ bypassCache: args.refresh });
        const result = estimateModelCost(
          pricing,
          {
            model: args.model,
            resolution: args.resolution,
            duration: args.duration,
            quality: args.quality,
            n: args.n ?? args.image_count,
            mode: args.mode,
            has_video_reference: args.has_video_reference,
            input_tokens: args.input_tokens,
            output_tokens: args.output_tokens,
            cache_read_tokens: args.cache_read_tokens,
            cache_write_tokens: args.cache_write_tokens,
          },
          links
        );

        if (!result.ok) {
          return jsonToolResult(
            {
              status: "invalid_parameters",
              error: result.error,
              available_models: result.available_models,
              available_options: result.available_options,
              links: {
                pricing: links.pricing,
                register: links.register,
                quick_start: links.quickStart,
              },
            },
            true
          );
        }

        return jsonToolResult({
          status: "ok",
          pricing_updated_at: pricing.updated_at,
          ...result.estimate,
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "estimate_cost", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 4: generate_video (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "generate_video",
    {
      title: "Generate Video via ModelHub",
      description:
        "Submit a video generation job to POST /v1/videos/generations (Seedance 2.0/2.5/2.6, HappyWan, Kling 4.5 Preview). Supports text-to-video, first/last frame keyframes, and omni_reference image/video/audio URLs. Defaults to wait=false (returns task_id immediately to avoid MCP timeouts); set wait=true to poll until completion.",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .describe("Video model ID (e.g. seedance-2.6-flash, seedance-2.6, seedance-2.5-flash, seedance-2.0-mini, happywan, kling-4.5-preview)."),
        prompt: z
          .string()
          .min(1)
          .describe("Video prompt. In omni_reference mode you may reference @image_file_1, @video_file_1, @audio_file_1."),
        functionMode: z
          .enum(["omni_reference", "first_last_frames"])
          .optional()
          .describe('Generation mode: "omni_reference" or "first_last_frames". Auto-defaults to "first_last_frames" when first_frame_url or last_frame_url is provided.'),
        ratio: z
          .string()
          .optional()
          .describe("Aspect ratio: 16:9, 9:16, 1:1, 4:3, 3:4, or 21:9."),
        resolution: z
          .string()
          .optional()
          .describe("Target resolution (model-dependent): 480p, 720p, 1080p, 2k, or 4k."),
        duration: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Video duration in integer seconds (4-15s for seedance-2.0*, 4-30s for seedance-2.5/2.6*, 4-45s for happywan/kling-4.5-preview)."),
        generate_audio: z
          .boolean()
          .optional()
          .describe("Whether to generate synchronized sound effects / audio."),
        first_frame_url: z
          .string()
          .url()
          .optional()
          .describe("Public HTTPS URL for the first keyframe (mapped to image_file_1 with first_last_frames mode)."),
        last_frame_url: z
          .string()
          .url()
          .optional()
          .describe("Public HTTPS URL for the last keyframe (mapped to image_file_2 with first_last_frames mode)."),
        image_urls: z
          .array(z.string().url())
          .optional()
          .describe("Public HTTPS reference image URLs (mapped to image_file_1..N)."),
        video_urls: z
          .array(z.string().url())
          .optional()
          .describe("Public HTTPS reference video URLs for omni_reference (mapped to video_file_1..N)."),
        audio_urls: z
          .array(z.string().url())
          .optional()
          .describe("Public HTTPS reference audio URLs for omni_reference (mapped to audio_file_1..N)."),
        wait: z
          .boolean()
          .optional()
          .default(false)
          .describe("If false (default), return task_id immediately so MCP does not time out. If true, poll GET /v1/videos/tasks/:taskId until a terminal status."),
        poll_interval_ms: z
          .number()
          .int()
          .min(50)
          .max(30_000)
          .optional()
          .describe("Polling interval in ms when wait=true (default 3000)."),
        timeout_ms: z
          .number()
          .int()
          .min(500)
          .max(600_000)
          .optional()
          .describe("Maximum wait timeout in ms when wait=true (default 300000)."),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "generate_video",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const payload: JsonObject = {
          model: args.model,
          prompt: args.prompt,
        };

        const hasKeyframes =
          args.first_frame_url !== undefined || args.last_frame_url !== undefined;
        const resolvedMode =
          args.functionMode ?? (hasKeyframes ? "first_last_frames" : undefined);
        if (resolvedMode !== undefined) {
          payload.functionMode = resolvedMode;
        }
        if (args.ratio !== undefined) payload.ratio = args.ratio;
        if (args.resolution !== undefined) payload.resolution = args.resolution;
        if (args.duration !== undefined) payload.duration = args.duration;
        if (args.generate_audio !== undefined) {
          payload.generate_audio = args.generate_audio;
        }

        const mergedImages: string[] = [];
        if (args.first_frame_url) mergedImages.push(args.first_frame_url);
        if (args.last_frame_url) mergedImages.push(args.last_frame_url);
        if (args.image_urls) mergedImages.push(...args.image_urls);
        mergedImages.forEach((url, index) => {
          payload[`image_file_${index + 1}`] = url;
        });

        args.video_urls?.forEach((url, index) => {
          payload[`video_file_${index + 1}`] = url;
        });
        args.audio_urls?.forEach((url, index) => {
          payload[`audio_file_${index + 1}`] = url;
        });

        const submitted = await client.createVideoGeneration(payload);
        const taskId = extractTaskId(submitted);
        const initialStatus = extractTaskStatus(submitted);

        if (args.wait && taskId && !isTerminalTaskStatus(initialStatus)) {
          const polled = await client.pollVideoTask(taskId, {
            pollIntervalMs: args.poll_interval_ms,
            timeoutMs: args.timeout_ms,
          });
          return jsonToolResult({
            status: polled.timed_out ? "timeout" : "completed_poll",
            task_id: taskId,
            polls: polled.polls,
            timed_out: polled.timed_out,
            result: polled.task,
            next_action: polled.timed_out
              ? `Task is still running. Call get_video_task with task_id="${taskId}" to keep checking.`
              : undefined,
            links: {
              pricing: links.pricing,
              model_page: links.modelPage(args.model),
            },
          });
        }

        return jsonToolResult({
          status: "submitted",
          task_id: taskId ?? null,
          wait: Boolean(args.wait),
          result: submitted,
          next_action: taskId
            ? `Call get_video_task with task_id="${taskId}" every 3-5 seconds to retrieve the final video URL.`
            : undefined,
          links: {
            pricing: links.pricing,
            model_page: links.modelPage(args.model),
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "generate_video", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 5: get_video_task (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "get_video_task",
    {
      title: "Get Video Generation Task Status",
      description:
        "Poll GET /v1/videos/tasks/:taskId for video generation status, progress, billing details, and final video URL.",
      inputSchema: {
        task_id: z
          .string()
          .min(1)
          .describe("The task_id returned by generate_video."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ task_id }) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "get_video_task",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const task = await client.getVideoTask(task_id);
        return jsonToolResult({
          task_id,
          status: extractTaskStatus(task) ?? "unknown",
          result: task,
          links: {
            pricing: links.pricing,
            quick_start: links.quickStart,
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "get_video_task", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 6: generate_image (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "generate_image",
    {
      title: "Generate Image via ModelHub",
      description:
        "Generate images via POST /v1/images/generations (or POST /v1/images/compositions when reference_image_urls are provided). Supports Seedream 5.5, GPT Image 2 / 2.5 / 2.6, and Nano Banana 2 / 3.",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .describe("Image model ID (e.g. seedream-5.5, gpt-image-2.6-flare, gpt-image-2.6-sunburst, gpt-image-2, nano-banana-3, nano-banana-2)."),
        prompt: z.string().min(1).describe("Image generation prompt."),
        resolution: z
          .string()
          .optional()
          .describe("Resolution (model-dependent): 512p, 1k, 1.5k, 2k, 3k, 4k, or 8k."),
        quality: z
          .string()
          .optional()
          .describe("Quality tier for GPT Image models: low, medium, high, xhigh, or max."),
        ratio: z
          .string()
          .optional()
          .describe("Aspect ratio (e.g. auto, 1:1, 16:9, 9:16, 4:3, 3:4, 21:9)."),
        n: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe("Number of images to generate (sent as image_count)."),
        image_count: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe("Alias for n: number of images to generate."),
        reference_image_urls: z
          .array(z.string().url())
          .optional()
          .describe("Optional public HTTPS reference image URLs; routes to POST /v1/images/compositions with image_file_1..N."),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "generate_image",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const payload: JsonObject = {
          model: args.model,
          prompt: args.prompt,
        };
        if (args.resolution !== undefined) payload.resolution = args.resolution;
        if (args.quality !== undefined) payload.quality = args.quality;
        if (args.ratio !== undefined) payload.ratio = args.ratio;
        const count = args.n ?? args.image_count;
        if (count !== undefined) payload.image_count = count;

        const hasRefs =
          args.reference_image_urls !== undefined &&
          args.reference_image_urls.length > 0;

        let result: JsonObject;
        if (hasRefs && args.reference_image_urls) {
          args.reference_image_urls.forEach((url, index) => {
            payload[`image_file_${index + 1}`] = url;
          });
          result = await client.createImageComposition(payload);
        } else {
          result = await client.createImageGeneration(payload);
        }

        return jsonToolResult({
          status: "ok",
          endpoint: hasRefs
            ? "/v1/images/compositions"
            : "/v1/images/generations",
          result,
          links: {
            pricing: links.pricing,
            model_page: links.modelPage(args.model),
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "generate_image", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 7: generate_audio (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "generate_audio",
    {
      title: "Generate or Process Audio via Seed Audio 1.5",
      description:
        "Submit an audio generation/processing job to POST /v1/audio/generations (seed-audio-1.5). Supports tts, omni_dubbing, video_translation (30 languages), and audio_separation (up to 6 tracks). Defaults to wait=false.",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .optional()
          .default("seed-audio-1.5")
          .describe('Audio model ID (default: "seed-audio-1.5").'),
        mode: z
          .enum(["omni_dubbing", "tts", "video_translation", "audio_separation"])
          .describe("Audio processing mode."),
        prompt: z
          .string()
          .optional()
          .describe("Generation prompt or audio separation instructions."),
        text: z
          .string()
          .optional()
          .describe("Text to speak (for tts mode)."),
        voice_id: z
          .string()
          .optional()
          .describe("Voice ID for tts mode (from GET /v1/audio/voices)."),
        target_language: z
          .string()
          .optional()
          .describe("Target language code for video_translation (e.g. en, zh, ja, ko, de, fr, es-MX)."),
        max_duration_seconds: z
          .number()
          .int()
          .min(1)
          .max(360)
          .optional()
          .describe("Optional duration reservation cap in seconds (1-360); unused delta is automatically refunded."),
        audio_config: z
          .record(z.unknown())
          .optional()
          .describe("Optional audio output settings (format, sample_rate, speech_rate, pitch_rate, emotion, emotion_scale)."),
        image_url: z
          .string()
          .url()
          .optional()
          .describe("Optional reference image URL (mapped to image_file_1)."),
        video_url: z
          .string()
          .url()
          .optional()
          .describe("Source/reference video URL (mapped to video_file_1; required for video_translation)."),
        audio_urls: z
          .array(z.string().url())
          .max(6)
          .optional()
          .describe("Reference/source audio URLs (mapped to audio_file_1..6)."),
        wait: z
          .boolean()
          .optional()
          .default(false)
          .describe("If false (default), return task_id immediately. If true, poll GET /v1/audio/tasks/:task_id until terminal."),
        poll_interval_ms: z
          .number()
          .int()
          .min(50)
          .max(30_000)
          .optional()
          .describe("Polling interval in ms when wait=true (default 3000)."),
        timeout_ms: z
          .number()
          .int()
          .min(500)
          .max(600_000)
          .optional()
          .describe("Maximum wait timeout in ms when wait=true (default 300000)."),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "generate_audio",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const payload: JsonObject = {
          model: args.model,
          mode: args.mode,
        };
        if (args.prompt !== undefined) payload.prompt = args.prompt;
        if (args.text !== undefined) payload.text = args.text;
        if (args.voice_id !== undefined) payload.voice_id = args.voice_id;
        if (args.target_language !== undefined) {
          payload.target_language = args.target_language;
        }
        if (args.max_duration_seconds !== undefined) {
          payload.max_duration_seconds = args.max_duration_seconds;
        }
        if (args.audio_config !== undefined) {
          payload.audio_config = args.audio_config;
        }
        if (args.image_url !== undefined) payload.image_file_1 = args.image_url;
        if (args.video_url !== undefined) payload.video_file_1 = args.video_url;
        args.audio_urls?.forEach((url, index) => {
          payload[`audio_file_${index + 1}`] = url;
        });

        const submitted = await client.createAudioGeneration(payload);
        const taskId = extractTaskId(submitted);
        const initialStatus = extractTaskStatus(submitted);

        if (args.wait && taskId && !isTerminalTaskStatus(initialStatus)) {
          const polled = await client.pollAudioTask(taskId, {
            pollIntervalMs: args.poll_interval_ms,
            timeoutMs: args.timeout_ms,
          });
          return jsonToolResult({
            status: polled.timed_out ? "timeout" : "completed_poll",
            task_id: taskId,
            polls: polled.polls,
            timed_out: polled.timed_out,
            result: polled.task,
            next_action: polled.timed_out
              ? `Audio task is still running. Call get_audio_task with task_id="${taskId}".`
              : undefined,
            links: {
              pricing: links.pricing,
              model_page: links.modelPage(args.model),
            },
          });
        }

        return jsonToolResult({
          status: "submitted",
          task_id: taskId ?? null,
          wait: Boolean(args.wait),
          result: submitted,
          next_action: taskId
            ? `Call get_audio_task with task_id="${taskId}" to check status and retrieve output audio/video URLs.`
            : undefined,
          links: {
            pricing: links.pricing,
            model_page: links.modelPage(args.model),
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "generate_audio", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 8: get_audio_task (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "get_audio_task",
    {
      title: "Get Audio Generation Task Status",
      description:
        "Poll GET /v1/audio/tasks/:task_id for Seed Audio 1.5 status, output URLs, and settled/refunded credits.",
      inputSchema: {
        task_id: z
          .string()
          .min(1)
          .describe("The task_id returned by generate_audio."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ task_id }) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "get_audio_task",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const task = await client.getAudioTask(task_id);
        return jsonToolResult({
          task_id,
          status: extractTaskStatus(task) ?? "unknown",
          result: task,
          links: {
            pricing: links.pricing,
            quick_start: links.quickStart,
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "get_audio_task", links }),
          true
        );
      }
    }
  );

  // ---------------------------------------------------------------------------
  // Tool 9: chat_completion (API key required -> onboarding hook if missing)
  // ---------------------------------------------------------------------------

  server.registerTool(
    "chat_completion",
    {
      title: "Chat Completion via ModelHub LLM Relay",
      description:
        "Call ModelHub's OpenAI-compatible POST /v1/chat/completions endpoint for Gemini 4 (gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-helium) and Claude 5.5 (claude-opus-5-5, claude-sonnet-5-5).",
      inputSchema: {
        model: z
          .string()
          .min(1)
          .describe("LLM model ID (e.g. gemini-4-neon, gemini-4-carbon, gemini-4-hydrogen, gemini-helium, claude-sonnet-5-5, claude-opus-5-5)."),
        messages: z
          .array(
            z.object({
              role: z.enum(["system", "user", "assistant"]),
              content: z.string(),
            })
          )
          .min(1)
          .describe("Conversation messages in OpenAI chat format."),
        temperature: z
          .number()
          .min(0)
          .max(2)
          .optional()
          .describe("Sampling temperature (0-2)."),
        max_tokens: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Maximum output tokens."),
        top_p: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Nucleus sampling probability."),
        reasoning_effort: z
          .enum(["low", "medium", "high", "xhigh"])
          .optional()
          .describe("Optional reasoning effort level supported by ModelHub LLM relay models."),
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (!client.hasApiKey()) {
        const guidance = await buildMissingApiKeyGuidance({
          toolName: "chat_completion",
          client,
          links,
        });
        return jsonToolResult(guidance);
      }

      try {
        const payload: JsonObject = {
          model: args.model,
          messages: args.messages,
          stream: false,
        };
        if (args.temperature !== undefined) {
          payload.temperature = args.temperature;
        }
        if (args.max_tokens !== undefined) payload.max_tokens = args.max_tokens;
        if (args.top_p !== undefined) payload.top_p = args.top_p;
        if (args.reasoning_effort !== undefined) {
          payload.reasoning_effort = args.reasoning_effort;
        }

        const completion = await client.createChatCompletion(payload);
        return jsonToolResult({
          status: "ok",
          result: completion,
          links: {
            pricing: links.pricing,
            model_page: links.modelPage(args.model),
          },
        });
      } catch (error) {
        return jsonToolResult(
          formatApiError({ error, toolName: "chat_completion", links }),
          true
        );
      }
    }
  );

  return { server, client };
}

export * from "./cache.js";
export * from "./client.js";
export * from "./config.js";
export * from "./guidance.js";
export * from "./pricing-logic.js";
export * from "./schemas.js";
