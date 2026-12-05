import {
  DEFAULT_MODEL_PROVIDER_ID,
  getManagedRuntimeSettings,
  getModelProviderSettings,
  type AppSettingsPatch,
  type AppSettingsV1
} from '@shared/app-settings'

export function initialSetupSettingsPatch(settings: AppSettingsV1): AppSettingsPatch {
  const provider = getModelProviderSettings(settings)
  const kun = getManagedRuntimeSettings(settings)
  const activeProviderId = kun.providerId?.trim() || DEFAULT_MODEL_PROVIDER_ID
  const usesAlternateProvider = activeProviderId !== DEFAULT_MODEL_PROVIDER_ID
  return {
    locale: settings.locale,
    theme: settings.theme,
    provider: {
      apiKey: provider.apiKey,
      baseUrl: provider.baseUrl,
      ...(usesAlternateProvider ? { providers: provider.providers } : {})
    },
    ...(usesAlternateProvider
      ? {
          agents: {
            kun: {
              providerId: activeProviderId,
              ...(kun.model?.trim() ? { model: kun.model.trim() } : {})
            }
          }
        }
      : {})
  }
}
