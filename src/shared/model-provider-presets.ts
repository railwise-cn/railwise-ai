import type {
  ImageGenerationProtocol,
  ModelEndpointFormat,
  ModelProviderImageCapabilityV1,
  ModelProviderProfileV1
} from './app-settings-types'

export type ModelProviderPresetId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'ollama'
  | 'moonshot'
  | 'zhipu'
  | 'dashscope'
  | 'volcengine'
  | 'siliconflow'
  | 'xiaomi'
  | 'minimax'

export const BUILT_IN_IMAGE_GENERATION_PRESET_IDS = [
  'volcengine',
  'dashscope',
  'gemini',
  'openai',
  'minimax'
] as const

export type BuiltInImageGenerationPresetId = (typeof BUILT_IN_IMAGE_GENERATION_PRESET_IDS)[number]

export type ModelProviderPreset = {
  id: ModelProviderPresetId
  name: string
  baseUrl: string
  endpointFormat: ModelEndpointFormat
  models: string[]
  image?: {
    protocol: ImageGenerationProtocol
    baseUrl: string
    models: string[]
  }
  docsUrl: string
  apiKeyUrl: string
}

export const MODEL_PROVIDER_PRESETS: ModelProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    endpointFormat: 'chat_completions',
    models: [
      'gpt-5.4',
      'gpt-5.4-mini',
      'gpt-4.1'
    ],
    image: {
      protocol: 'openai-images',
      baseUrl: 'https://api.openai.com/v1',
      models: ['gpt-image-1']
    },
    docsUrl: 'https://platform.openai.com/docs/api-reference',
    apiKeyUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    endpointFormat: 'messages',
    models: [
      'claude-sonnet-4-6',
      'claude-opus-4-6',
      'claude-haiku-4-5'
    ],
    docsUrl: 'https://docs.anthropic.com/en/api/messages',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    endpointFormat: 'chat_completions',
    models: [
      'gemini-2.5-pro',
      'gemini-2.5-flash'
    ],
    image: {
      protocol: 'gemini-image',
      baseUrl: 'https://generativelanguage.googleapis.com',
      models: [
        'gemini-3-pro-image-preview',
        'gemini-2.5-flash-image',
        'gemini-nano-banana-3'
      ]
    },
    docsUrl: 'https://ai.google.dev/gemini-api/docs/image-generation',
    apiKeyUrl: 'https://aistudio.google.com/apikey'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    endpointFormat: 'chat_completions',
    models: [
      'deepseek/deepseek-chat',
      'anthropic/claude-sonnet-4-6',
      'openai/gpt-5.4'
    ],
    docsUrl: 'https://openrouter.ai/docs/quickstart',
    apiKeyUrl: 'https://openrouter.ai/settings/keys'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地模型',
    baseUrl: 'http://127.0.0.1:11434/v1',
    endpointFormat: 'chat_completions',
    models: [
      'qwen3:14b',
      'deepseek-r1:14b',
      'llama3.3'
    ],
    docsUrl: 'https://docs.ollama.com/api/openai-compatibility',
    apiKeyUrl: ''
  },
  {
    id: 'moonshot',
    name: 'Moonshot / Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    endpointFormat: 'chat_completions',
    models: [
      'kimi-k2-0905-preview',
      'moonshot-v1-auto'
    ],
    docsUrl: 'https://platform.moonshot.cn/docs/overview',
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys'
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    endpointFormat: 'chat_completions',
    models: [
      'glm-4.7',
      'glm-4.5-air'
    ],
    docsUrl: 'https://docs.bigmodel.cn/cn/guide/start/model-overview',
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys'
  },
  {
    id: 'dashscope',
    name: '通义千问 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    endpointFormat: 'chat_completions',
    models: [
      'qwen3-max',
      'qwen-plus',
      'qwen-turbo'
    ],
    image: {
      protocol: 'dashscope-image',
      baseUrl: 'https://dashscope.aliyuncs.com',
      models: [
        'qwen-image-3.0',
        'qwen-image-3.0-pro',
        'wan2.7-image-pro',
        'wan2.7-image',
        'wan2.6-t2i',
        'qwen-image-2.0-pro'
      ]
    },
    docsUrl: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
    apiKeyUrl: 'https://bailian.console.aliyun.com/?tab=model#/api-key'
  },
  {
    id: 'volcengine',
    name: '火山方舟 · 豆包 Seedream',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    endpointFormat: 'chat_completions',
    models: [
      'doubao-seed-1-6-250615'
    ],
    image: {
      protocol: 'openai-images',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      models: [
        'doubao-seedream-5-0-pro-260628',
        'doubao-seedream-5-0-flash-260915',
        'doubao-seedream-4-5-251128',
        'doubao-seedream-3-0-t2i-250415'
      ]
    },
    docsUrl: 'https://www.volcengine.com/docs/82379/1541523',
    apiKeyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey'
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    endpointFormat: 'chat_completions',
    models: [
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen3-32B'
    ],
    image: {
      protocol: 'openai-images',
      baseUrl: 'https://api.siliconflow.cn/v1',
      models: ['Kwai-Kolors/Kolors']
    },
    docsUrl: 'https://docs.siliconflow.cn/cn/userguide/quickstart',
    apiKeyUrl: 'https://cloud.siliconflow.cn/account/ak'
  },
  {
    id: 'xiaomi',
    name: 'Xiaomi',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    endpointFormat: 'chat_completions',
    models: [
      'mimo-v2-omni',
      'mimo-v2.5-pro-ultraspeed',
      'mimo-v2-pro',
      'mimo-v2.5',
      'mimo-v2-flash',
      'mimo-v2.5-pro'
    ],
    docsUrl: 'https://platform.xiaomimimo.com/#/docs',
    apiKeyUrl: 'https://platform.xiaomimimo.com/#/console/api-keys'
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    endpointFormat: 'messages',
    models: [
      'MiniMax-M2.5',
      'MiniMax-M3',
      'MiniMax-M2.5-highspeed',
      'MiniMax-M2.7',
      'MiniMax-M2',
      'MiniMax-M2.7-highspeed',
      'MiniMax-M2.1'
    ],
    image: {
      protocol: 'minimax-image',
      baseUrl: 'https://api.minimaxi.com',
      models: ['image-01']
    },
    docsUrl: 'https://platform.minimax.io/docs/api-reference/text-anthropic-api',
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key'
  }
]

export function getModelProviderPreset(id: string): ModelProviderPreset | null {
  return MODEL_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null
}

export function modelProviderPresetProfile(
  preset: ModelProviderPreset,
  apiKey = ''
): ModelProviderProfileV1 {
  return {
    id: preset.id,
    name: preset.name,
    apiKey: apiKey.trim(),
    baseUrl: preset.baseUrl,
    endpointFormat: preset.endpointFormat,
    models: [...preset.models],
    ...(preset.image ? { image: modelProviderPresetImageCapability(preset.image) } : {})
  }
}

function modelProviderPresetImageCapability(
  image: NonNullable<ModelProviderPreset['image']>
): ModelProviderImageCapabilityV1 {
  return {
    protocol: image.protocol,
    baseUrl: image.baseUrl,
    models: [...image.models]
  }
}
