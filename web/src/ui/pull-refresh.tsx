import { Icon } from './icon.tsx';
import type { PullToRefreshState } from '../shared/ui/use-pull-to-refresh.ts';
import { t } from '../shared/i18n/index.ts';
import '../styles/pull-refresh.css';

/** Hint that sits at the top of a pull-to-refresh scroller. */
export function PullRefreshIndicator({
  distance,
  refreshing,
  armed,
  idle = t('common.pull.idleLibrary'),
  release = t('common.pull.releaseLibrary'),
  busy = t('common.pull.busyLibrary'),
}: PullToRefreshState & {
  /** Shown before the finger passes the threshold. */
  idle?: string;
  /** Shown once releasing will refresh. */
  release?: string;
  /** Shown while the refresh is running. */
  busy?: string;
}) {
  if (!distance && !refreshing) return null;
  const label = refreshing ? busy : armed ? release : idle;
  return (
    <div
      className="pull-refresh"
      data-armed={armed || refreshing ? 'true' : undefined}
      data-refreshing={refreshing ? 'true' : undefined}
      style={{ height: distance || undefined }}
      role="status"
      aria-live="polite"
    >
      <span className="pull-refresh-mark" aria-hidden="true">
        <Icon name="refresh" size={16} />
      </span>
      <span className="pull-refresh-label">{label}</span>
    </div>
  );
}
