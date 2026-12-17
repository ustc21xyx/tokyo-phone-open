let settings;

export function initializeWorker(initial) {
  if (settings) throw new Error('An engine worker can only be initialized once');
  settings = { ...initial, providers: initial.providers || {} };
}

export function workerSettings() {
  if (!settings) throw new Error('Missing account runtime configuration');
  return settings;
}

export function updateProviders(providers) {
  workerSettings().providers = providers;
}

export function configuredModel() {
  const model = workerSettings().providers.model;
  if (!model?.apiKey || !model.baseUrl) throw new Error('请先配置模型 API');
  return model;
}

export function configuredNovelAi() {
  const token = workerSettings().providers.novelai?.token;
  if (!token) throw new Error('请先配置 NovelAI Token');
  return token;
}
