// Shared provider presets used by both summarize-client.mjs (runtime) and
// welcome.html (onboarding). Adding a new provider is a single entry here —
// no registry, no dispatch table, no other file changes required.

export const PROVIDERS = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    defaultBaseURL: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    keyURL: 'https://aistudio.google.com/apikey',
    keyPlaceholder: 'AIza…',
    keyHint: 'Bắt đầu bằng AIza...',
    keyPrefix: 'AIza',
    // Gemini hosts its own endpoint; baseURL only makes sense as a proxy.
    // Hide the field by default — user can opt-in via a checkbox if needed.
    supportsBaseURL: false,
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultBaseURL: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
    keyURL: 'https://console.anthropic.com/settings/keys',
    keyPlaceholder: 'sk-ant-…',
    keyHint: 'Bắt đầu bằng sk-ant-...',
    keyPrefix: 'sk-ant-',
    supportsBaseURL: false,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (hoặc tương thích)',
    defaultBaseURL: 'https://api.openai.com',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o'],
    keyURL: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'sk-…',
    keyHint: 'Bắt đầu bằng sk-...',
    keyPrefix: 'sk-',
    // OpenAI is where baseURL shines — OpenRouter, Azure, Ollama, etc.
    supportsBaseURL: true,
  },
};