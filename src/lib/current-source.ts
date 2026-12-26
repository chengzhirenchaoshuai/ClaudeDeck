/** 当前界面对应的来源（见 cli-source.ts）：远程环境按主机，本机按启用的服务商 */
import { useProviderStore } from '../stores/providerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { hostSource, providerSource } from './cli-source';

function sourceOf(activeEnv: string, providerId: string | null): string {
  return activeEnv !== 'local' ? hostSource(activeEnv) : providerSource(providerId);
}

export function currentSource(): string {
  return sourceOf(useSettingsStore.getState().activeEnv, useProviderStore.getState().activeProviderId);
}

export function useCurrentSource(): string {
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const providerId = useProviderStore((s) => s.activeProviderId);
  return sourceOf(activeEnv, providerId);
}
