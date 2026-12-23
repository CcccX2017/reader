import type { QueryClient } from '@tanstack/react-query';
import type { ReaderApi } from '../../api/client.ts';
import { notify } from '../../ui/notifications.ts';
import { t } from '../i18n/index.ts';

/**
 * One manual library sync: scan the mount, then refetch every list that shows
 * books. `scanLibrary` already drops the transport GET cache for books/browse;
 * this then refetches the React Query screens. The pull indicator covers "in
 * progress"; only the outcome is toasted.
 */
export async function syncLibraryOnce(api: ReaderApi, queryClient: QueryClient): Promise<void> {
  try {
    const result = await api.scanLibrary();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['shelf'] }),
      queryClient.invalidateQueries({ queryKey: ['shelf-groups'] }),
      queryClient.invalidateQueries({ queryKey: ['library-books'] }),
      queryClient.invalidateQueries({ queryKey: ['library-browse'] }),
      queryClient.invalidateQueries({ queryKey: ['library-files'] }),
      queryClient.invalidateQueries({ queryKey: ['home'] }),
      queryClient.invalidateQueries({ queryKey: ['subscriptions'] }),
    ]);
    const parts = [
      result.added ? t('library.sync.added', { count: result.added }) : '',
      result.updated ? t('library.sync.updated', { count: result.updated }) : '',
      result.removed ? t('library.sync.removed', { count: result.removed }) : '',
    ].filter(Boolean);
    notify(parts.length ? t('library.sync.changed', { changes: parts.join(' · ') }) : t('library.sync.done'), {
      kind: 'success',
    });
  } catch (reason) {
    notify(reason instanceof Error ? reason.message : t('library.sync.failed'), { kind: 'error' });
    throw reason;
  }
}
