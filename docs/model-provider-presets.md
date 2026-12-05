# Model Provider Presets

## Context

DeepChat handles model suppliers in two layers:

- A default provider catalog stores provider id, display name, base URL, API type,
  documentation links, and whether the provider is enabled.
- A runtime registry maps each provider or API type to a request protocol such as
  OpenAI-compatible chat completions or Anthropic messages.

WorkWise Agent Runtime already has the runtime half in a smaller form. Settings store
`provider.providers[]`, the active WorkWise Agent Runtime runtime stores `providerId`, and the
runtime resolves the selected provider into API key, base URL, and endpoint
format. The model endpoint formats already cover OpenAI Chat Completions,
OpenAI Responses, and Anthropic Messages.

## Design

Do not add a second runtime or a DeepChat-style provider presenter. Add a small
shared provider preset catalog that produces existing `ModelProviderProfileV1`
objects.

The Settings > Providers panel should let users:

- add a blank custom provider as before,
- add a known preset provider,
- select the newly added preset as the active WorkWise Agent Runtime provider,
- keep provider fields editable after creation,
- configure optional image-generation capabilities on a provider.

Preset providers remain opt-in because this project does not have a separate
enabled/disabled provider flag. Adding every known provider by default would
make all of their models appear in the composer before credentials are set.

## Built-In Presets

Opt-in presets available in **Settings → Providers** (`src/shared/model-provider-presets.ts`):

- **OpenAI** (`openai`): `https://api.openai.com/v1` (`chat_completions`), `gpt-5.4`, `gpt-5.4-mini`, `gpt-4.1`, image: `gpt-image-1` (`openai-images`)
- **Anthropic Claude** (`anthropic`): `https://api.anthropic.com` (`messages`), `claude-sonnet-4-6`, `claude-opus-4-6`, `claude-haiku-4-5`
- **OpenRouter** (`openrouter`): `https://openrouter.ai/api/v1` (`chat_completions`), `deepseek/deepseek-chat`, `anthropic/claude-sonnet-4-6`, `openai/gpt-5.4`
- **Ollama 本地模型** (`ollama`): `http://127.0.0.1:11434/v1` (`chat_completions`), `qwen3:14b`, `deepseek-r1:14b`, `llama3.3`
- **Moonshot / Kimi** (`moonshot`): `https://api.moonshot.cn/v1` (`chat_completions`), `kimi-k2-0905-preview`, `moonshot-v1-auto`
- **智谱 GLM** (`zhipu`): `https://open.bigmodel.cn/api/paas/v4` (`chat_completions`), `glm-4.7`, `glm-4.5-air`
- **通义千问 Qwen** (`dashscope`): `https://dashscope.aliyuncs.com/compatible-mode/v1` (`chat_completions`), `qwen3-max`, `qwen-plus`, `qwen-turbo`
- **硅基流动 SiliconFlow** (`siliconflow`): `https://api.siliconflow.cn/v1` (`chat_completions`), `deepseek-ai/DeepSeek-V3`, `Qwen/Qwen3-32B`, image: `Kwai-Kolors/Kolors` (`openai-images`)
- **Xiaomi** (`xiaomi`): `https://api.xiaomimimo.com/v1` (`chat_completions`), `mimo-v2-omni`, `mimo-v2.5-pro-ultraspeed`, `mimo-v2-pro`, `mimo-v2.5`, `mimo-v2-flash`, `mimo-v2.5-pro`
- **MiniMax** (`minimax`): `https://api.minimaxi.com/anthropic` (`messages`), `MiniMax-M2.5`, `MiniMax-M3`, `MiniMax-M2.5-highspeed`, `MiniMax-M2.7`, `MiniMax-M2`, `MiniMax-M2.7-highspeed`, `MiniMax-M2.1`, image: `image-01` (`minimax-image` at `https://api.minimaxi.com`)

Presets are not locked. Users can edit base URLs, protocols, and model IDs if provider endpoints change.
