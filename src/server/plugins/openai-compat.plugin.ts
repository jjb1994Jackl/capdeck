import providers from '../config/openai-providers.json' with { type: 'json' };
import { OpenAICompatBridge, providerKey } from '../openai-compat-bridge.js';
import type { PluginAbout, PluginSetup } from '../../shared/contract.js';
import type { AccProfileConfig } from '../services/profile-config.js';

export function variants(profile?: AccProfileConfig): Array<{ about: PluginAbout; setup: PluginSetup }> {
  if (!profile?.configured) return [];
  return providers.filter(provider => profile.enabledEngines.includes(provider.id)).map(provider => {
    const settings = profile.engines[provider.id] ?? {};
    return {
      about: { id: provider.id, label: provider.label + ' API', detect: () => ({
        // A local server without credentials is deliberately enabled through the workbench.
        installed: !!provider.keyEnv && !!(settings.model || provider.models.length) && !!providerKey(provider, settings),
      }) },
      setup: context => {
        const bridge = new OpenAICompatBridge(provider, settings, profile.dataDir);
        context.registerEngine(bridge);
        return () => bridge.dispose();
      },
    };
  });
}
