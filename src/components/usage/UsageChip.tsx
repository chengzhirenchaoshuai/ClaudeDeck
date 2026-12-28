import { useEffect, useMemo, useRef } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useProviderStore } from '../../stores/providerStore';
import { useUsageStore } from '../../stores/usageStore';
import { useT } from '../../lib/i18n';
import { summarize, totalTokens, formatTokens, rowsOfEnv } from '../../lib/usage';
import { LOCAL_ENV } from '../../lib/run-env';
import { finishedSessionIds } from '../../lib/session-finish';

/** 顶部栏的用量小条：当前环境今日的 token，直装时使用 DeepSeek 供应商会附带账户余额（容器 / 远程主机不用本机供应商，不显示也不查询）；点击打开用量面板 */
export function UsageChip() {
  const t = useT();
  const toggleUsage = useSettingsStore((s) => s.toggleUsage);
  const custom = useSettingsStore((s) => s.customModelPrices);
  const stats = useUsageStore((s) => s.stats);
  const remote = useUsageStore((s) => s.remote);
  const balance = useUsageStore((s) => s.balance);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const isRemote = activeEnv !== LOCAL_ENV;
  // 换了供应商、或改了它的配置，余额就要重查
  const providerKey = useProviderStore((s) => {
    const p = s.providers.find((x) => x.id === s.activeProviderId);
    return p ? `${p.id}:${p.updatedAt}` : '';
  });
  const shownKey = useRef(providerKey);
  useEffect(() => {
    if (shownKey.current === providerKey) return;
    shownKey.current = providerKey;
    useUsageStore.setState({ balance: null, balanceError: '' });
    if (isRemote) return;
    // 供应商配置延迟 500ms 写盘，后端按磁盘上的配置查余额，等写完再查
    const timer = setTimeout(() => { void useUsageStore.getState().refreshBalance(); }, 1000);
    return () => clearTimeout(timer);
  }, [providerKey, isRemote]);

  useEffect(() => {
    // 远程用量读取很慢，只读当前主机，并且 30 分钟内不重复读（refreshRemote 自己控制）
    const update = (force: boolean) => {
      const { refresh, refreshBalance, refreshRemote } = useUsageStore.getState();
      void refresh(force);
      if (activeEnv === LOCAL_ENV) void refreshBalance();
      else void refreshRemote(activeEnv);
    };
    update(false);
    // 用量文件在会话运行时持续增长，5 分钟刷新一次；会话结束时也刷新
    const timer = setInterval(() => update(true), 5 * 60 * 1000);
    const unsubscribe = useSessionStore.subscribe((state, prev) => {
      if (state.runningSessions === prev.runningSessions) return;
      if (finishedSessionIds(prev.runningSessions, state.runningSessions).length > 0) {
        // 稍等片刻，让 CLI 把最后的记录写入文件
        setTimeout(() => update(true), 3000);
      }
    });
    return () => { clearInterval(timer); unsubscribe(); };
  }, [activeEnv]);

  // 只算当前环境，全部来源的合计在用量面板里看
  const today = useMemo(() => {
    const rows = rowsOfEnv(activeEnv, stats, remote);
    return rows && totalTokens(summarize(rows, 'today', custom).totals);
  }, [activeEnv, stats, remote, custom]);
  const remoteError = remote[activeEnv]?.error;
  const firstBalance = isRemote ? undefined : balance?.balances[0];

  return (
    <button
      onClick={() => toggleUsage('usage')}
      className="hidden lg:inline-flex items-center gap-1.5 h-6 px-2 rounded-lg whitespace-nowrap
        bg-bg-secondary/60 border border-border-subtle text-[10px] text-text-tertiary
        hover:text-text-primary hover:bg-bg-secondary transition-smooth"
      title={isRemote ? `${t('usage.title')} · ${activeEnv}${remoteError ? `\n${remoteError}` : ''}` : t('usage.title')}
    >
      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round">
        <path d="M3 13V8M8 13V3M13 13V6" />
      </svg>
      <span>{t('usage.period.today')} {today === null ? (remoteError ? '—' : '…') : formatTokens(today)}</span>
      {firstBalance && (
        <span className="text-text-secondary">
          · {firstBalance.currency === 'CNY' ? '¥' : '$'}{firstBalance.total}
        </span>
      )}
    </button>
  );
}
