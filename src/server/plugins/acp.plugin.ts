import registry from '../config/acp-registry.json' with { type: 'json' };
import { AcpBridge, findExecutable } from '../acp-bridge.js';
import type { PluginAbout, PluginSetup } from '../../shared/contract.js';
import type { AccProfileConfig } from '../services/profile-config.js';

export function variants(profile?: AccProfileConfig): Array<{ about: PluginAbout; setup: PluginSetup }> {
  if (!profile?.configured) return [];
  return registry.filter(entry => profile.enabledEngines.includes(entry.id)).map(entry => {
    const settings = profile.engines[entry.id] ?? {};
    return {
      about: { id: entry.id, label: entry.label, description: entry.loginHint, detect: () => {
        const where = findExecutable(entry,settings);
        return { installed: !!where && (!entry.requiresArgs || !!settings.args?.length), where };
      } },
      setup: context => {
        const bridge = new AcpBridge(entry, settings, profile.dataDir);
        context.registerEngine(bridge);
        return () => bridge.dispose();
      },
    };
  });
}
