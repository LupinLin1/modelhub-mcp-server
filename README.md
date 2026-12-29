# ModelHub MCP Server (`@modelhub-cc/mcp-server`)

[![CI](https://github.com/modelhub-cc/modelhub-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/modelhub-cc/modelhub-mcp-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)

Official [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for **[ModelHub](https://modelhub.cc/?utm_source=mcp&utm_medium=github)** — query real-time model specs and pricing with **zero API key**, and generate videos (**Seedance 2.0 / 2.5 / 2.6**, **HappyWan**, **Kling 4.5 Preview**), images (**Seedream 5.5**, **GPT Image 2 / 2.5 / 2.6**, **Nano Banana 2 / 3**), audio (**Seed Audio 1.5**), and LLM completions (**Gemini 4**, **Claude 5.5**) directly from Claude Desktop, Claude Code, Cursor, Windsurf, OpenCode, or Antigravity.

> **Try immediately — no API key required!**
> `list_models`, `get_pricing`, `estimate_cost`, and the live `modelhub://pricing` / `modelhub://models` resources work out of the box against ModelHub's unauthenticated live endpoints (`/api/pricing` and `/v1/models`).
> Ready to generate? **[Register free to claim 100 starter credits](https://modelhub.cc/register?utm_source=mcp&utm_medium=github)** — credits never expire, and failed, timed-out, or moderation-blocked jobs are **100% automatically refunded**.

---

## Quick Start (Zero-Key & Authenticated)

> Note: Links in this GitHub README use `utm_source=mcp&utm_medium=github`; runtime links returned by the npm MCP server automatically carry `utm_source=mcp&utm_medium=npm`.

### 1. Claude Desktop

Add to your `claude_desktop_config.json` (omit `env` to try zero-key catalog/pricing/cost estimation first):

```json
{
  "mcpServers": {
    "modelhub": {
      "command": "npx",
      "args": ["-y", "@modelhub-cc/mcp-server"],
      "env": {
        "MODELHUB_API_KEY": "pk_your_modelhub_api_key"
      }
    }
  }
}
```

### 2. Claude Code

```bash
# Zero-key mode (live models, pricing, and cost estimator work immediately)
claude mcp add modelhub -- npx -y @modelhub-cc/mcp-server

# Authenticated mode (enables video, image, audio, and LLM generation)
claude mcp add modelhub -e MODELHUB_API_KEY=pk_your_modelhub_api_key -- npx -y @modelhub-cc/mcp-server
```

### 3. Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "modelhub": {
      "command": "npx",
      "args": ["-y", "@modelhub-cc/mcp-server"],
      "env": {
        "MODELHUB_API_KEY": "pk_your_modelhub_api_key"
      }
    }
  }
}
```

### 4. OpenCode

Add to `~/.config/opencode/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "modelhub": {
      "type": "local",
      "command": ["npx", "-y", "@modelhub-cc/mcp-server"],
      "environment": {
        "MODELHUB_API_KEY": "{env:MODELHUB_API_KEY}"
      }
    }
  }
}
```

### 5. Windsurf / Antigravity / Any stdio MCP Client

```json
{
  "mcpServers": {
    "modelhub": {
      "command": "npx",
      "args": ["-y", "@modelhub-cc/mcp-server"],
      "env": {
        "MODELHUB_API_KEY": "pk_your_modelhub_api_key"
      }
    }
  }
}
```

---

## Zero-Key Experience & 100 Free Starter Credits

When `MODELHUB_API_KEY` is **not set**:

- **`list_models`**, **`get_pricing`**, and **`estimate_cost`** work immediately using live data from `GET /v1/models` and `GET /api/pricing` (cached in memory for 5 minutes).
- Calling any generation tool (`generate_video`, `generate_image`, `generate_audio`, `chat_completion`, etc.) returns a **structured onboarding guide** with real-time starter-friendly model pricing (runnable within the 100 free credits), a direct registration link, and a one-line setup snippet — never a bare `401` error.

Useful links:
- **Free Registration (+100 Starter Credits)**: https://modelhub.cc/register?utm_source=mcp&utm_medium=github
- **Live Pricing & Recharge Tiers**: https://modelhub.cc/pricing?utm_source=mcp&utm_medium=github
- **Quick Start & API Keys**: https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=github
- **Model Catalog**: https://modelhub.cc/models?utm_source=mcp&utm_medium=github
- **Interactive Pricing Calculator**: https://modelhub.cc/tools/pricing-calculator?utm_source=mcp&utm_medium=github

---

## Tools & Resources

### MCP Tools

| Tool | API Key Required | Description |
|---|---|---|
| `list_models` | **No** | Lists live models from `/v1/models` + `/api/pricing`. Filter by `media_type` (`video\|image\|audio\|llm`) and `starter_friendly` (fits within 100 free starter credits). |
| `get_pricing` | **No** | Fetches exact credits, CNY (`100 cr = ¥1`), and USD (`600 cr = $1`) rates, monthly volume discounts, and prepaid packages by `model` slug or `media_type`. |
| `estimate_cost` | **No** | Estimates exact credits, CNY, and USD for video (`resolution`, `duration`), image (`resolution`, `quality`, `n`), audio (`mode`, `duration`), or LLM (`input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`), explicitly showing whether the job fits in the 100 free starter credits. |
| `generate_video` | Yes* | Submits to `POST /v1/videos/generations` (`seedance-2.6`, `seedance-2.6-flash`, `seedance-2.5`, `seedance-2.5-flash`, `seedance-2.0*`, `happywan*`, `kling-4.5-preview`). Supports `first_frame_url`, `last_frame_url`, `image_urls`, `video_urls`, `audio_urls`. Defaults to `wait: false` (returns `task_id` immediately to prevent MCP timeouts); set `wait: true` to poll to completion. |
| `get_video_task` | Yes* | Polls `GET /v1/videos/tasks/:taskId` for status and final MP4 URL. |
| `generate_image` | Yes* | Generates images via `POST /v1/images/generations` (or `POST /v1/images/compositions` when `reference_image_urls` are passed) for `seedream-5.5`, `gpt-image-2*`, and `nano-banana-2/3`. |
| `generate_audio` | Yes* | Submits `seed-audio-1.5` jobs to `POST /v1/audio/generations` (`tts`, `omni_dubbing`, `video_translation`, `audio_separation`), with optional `wait: true` polling. |
| `get_audio_task` | Yes* | Polls `GET /v1/audio/tasks/:task_id` for audio outputs and settled/refunded credits. |
| `chat_completion` | Yes* | Calls OpenAI-compatible `POST /v1/chat/completions` (`gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-helium`, `claude-opus-5-5`, `claude-sonnet-5-5`). |

\* Without `MODELHUB_API_KEY`, returns structured live-priced onboarding guidance instead of failing with a bare 401.

### MCP Resources

| URI | API Key Required | Description |
|---|---|---|
| `modelhub://pricing` | **No** | Live JSON feed from `GET /api/pricing` (with UTM-tagged page/model links). |
| `modelhub://models` | **No** | Live JSON feed from `GET /v1/models`. |

---

## Configuration (Environment Variables)

| Variable | Required | Default | Description |
|---|---|---|---|
| `MODELHUB_API_KEY` | Optional | — | Your `pk_...` API key from [ModelHub Quick Start](https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=github). Required only for generation tools. |
| `MODELHUB_BASE_URL` | Optional | `https://modelhub.cc` | Override API origin (e.g., staging or custom proxy). |
| `MODELHUB_CACHE_TTL_MS` | Optional | `300000` | In-memory cache TTL in ms for `/api/pricing` and `/v1/models` (default 5 minutes). |

---

## 中文快速入口

- **零 Key 直接试用**：不配置 `MODELHUB_API_KEY` 也可直接调用 `list_models`、`get_pricing`、`estimate_cost` 及 `modelhub://pricing` / `modelhub://models` 资源，实时查询 Seedance 2.0/2.5/2.6、Seedream 5.5、GPT Image 2.6、Nano Banana 3、Seed Audio 1.5 及 Gemini 4 / Claude 5.5 的积分与人民币/美元报价。
- **免费领取 100 体验积分**：[前往 ModelHub 免费注册](https://modelhub.cc/register?utm_source=mcp&utm_medium=github)（新用户注册即送 100 积分，永久不过期，任务失败或审核拦截 100% 自动退分；100 积分 = ¥1，可直接试跑 `seedance-2.6-flash`、`seedance-2.0-mini`、`seedream-5.5`、`gpt-image-2`、`seed-audio-1.5` 及全部 LLM 模型）。
- **查看实时定价与快速接入**：[实时价格页](https://modelhub.cc/pricing?utm_source=mcp&utm_medium=github) · [快速上手与密钥管理](https://modelhub.cc/quick-start?utm_source=mcp&utm_medium=github)

---

## Development

```bash
npm install
npm run typecheck
npm run build
npm test              # Runs unit tests + live read-only smoke test
npm run test:unit     # Offline unit tests only
npm run test:smoke    # Live read-only smoke test against modelhub.cc
npm pack --dry-run    # Inspect publishable tarball contents
```

### Maintainer Release Guide (npm Trusted Publishing via OIDC)

1. **Bootstrap first release (`0.1.0`) locally with 2FA**: npm Trusted Publishing requires the package page to already exist on npmjs.com, so run `npm publish --access public` once locally with 2FA / OTP to create `@modelhub-cc/mcp-server@0.1.0`.
2. **Bind Trusted Publisher on npmjs.com**: open `@modelhub-cc/mcp-server` → **Settings** → **Trusted Publishers** → **GitHub Actions**, and bind:
   - **Organization or user**: `modelhub-cc`
   - **Repository**: `modelhub-mcp-server`
   - **Workflow filename**: `publish.yml`
   - **Environment**: *(leave blank)*
3. **Automated subsequent releases**: bump `version` in `package.json` (and `server.json`), merge to `main`, then create and publish a GitHub Release (or manually run **Actions → Publish to npm → Run workflow**). `.github/workflows/publish.yml` runs `npm ci`, `typecheck`, `build`, `test:unit`, and `npm publish --provenance --access public` using GitHub Actions OIDC with no long-lived `NPM_TOKEN` secret.
4. **Official MCP Registry (`server.json`)**: kept decoupled from `publish.yml` so registry preview changes never block npm publishing; once the new version is live on npmjs.com, publish `server.json` (`io.github.modelhub-cc/modelhub-mcp-server`) via `mcp-publisher`.

## License

MIT © [LupinLin1](LICENSE)
