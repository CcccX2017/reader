import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type JSX } from 'react';
import type { ReadingState } from '../../api/types.ts';
import { useRuntime } from '../../app/providers/runtime-context.tsx';
import { useAuthStore } from '../../shared/stores/auth.store.ts';
import type { MenuItems } from '../../ui/action-menu.tsx';
import { DialogView, type Dialog } from '../../ui/dialog.tsx';
import type { IconName } from '../../ui/icon.tsx';
import type { Picking } from '../../ui/cover-actions.tsx';
import { FloatingNotice } from '../../ui/floating-notice.tsx';
import { notify } from '../../ui/notifications.ts';
import { BookMetadataSheet } from '../../ui/book-metadata-sheet.tsx';
import { describeShelfAction, SHELF_ACTION_LABELS } from '../../ui/shelf-membership.ts';
import { Icon } from '../../ui/toolkit.tsx';
import { useCustomCover } from './custom-cover.tsx';
import { t } from '../../shared/i18n/index.ts';

export const READING_LABELS: Record<ReadingState, string> = {
  get reading() {
    return t('shelf.status.reading');
  },
  get want() {
    return t('shelf.status.want');
  },
  get finished() {
    return t('shelf.status.finished');
  },
};
export const READING_STATES = ['reading', 'want', 'finished'] as const;

/** A book the selection bar can act on. `shelfState` is omitted on the shelf, where every book is on it. */
export interface SelectableBook {
  id: string;
  title: string;
  author?: string;
  format?: string | null;
  readingState?: ReadingState | null;
  manualFields?: string[];
  shelfState?: 'on' | 'off';
}

export interface SelectAction {
  label: string;
  icon: IconName;
  danger?: boolean;
  disabled?: boolean;
  onSelect(): void;
}

const onShelf = (book: SelectableBook) => book.shelfState !== 'off';

/**
 * Phone selection shared by 书架, 首页 and 书库.
 *
 * `null` is browsing. An array, even an empty one, is the selection screen.
 * `resetKey` drops the selection when the list the reader is looking at changes.
 *
 * Pages keep the browsing header in layout (hidden) and overlay `BookSelectHead`,
 * and pin `BookSelectBar` with `position: fixed`, so entering selection does not
 * shove the grid under a still-down finger.
 */
export function useBookPicking<T extends { id: string }>(books: T[], resetKey: unknown) {
  const [picked, setPicked] = useState<string[] | null>(null);
  useEffect(() => {
    setPicked(null);
  }, [resetKey]);
  const chosen = useMemo(
    () => (picked === null ? [] : books.filter((book) => picked.includes(book.id))),
    [picked, books],
  );
  const allPicked = books.length > 0 && books.every((book) => picked?.includes(book.id));
  const bind = (book: T): Picking => ({
    active: picked !== null,
    selected: picked?.includes(book.id) ?? false,
    onHold: () => setPicked((ids) => (ids?.includes(book.id) ? ids : [...(ids ?? []), book.id])),
    onToggle: () =>
      setPicked((ids) => (ids?.includes(book.id) ? ids.filter((id) => id !== book.id) : [...(ids ?? []), book.id])),
  });
  return {
    active: picked !== null,
    chosen,
    allPicked,
    count: chosen.length,
    finish: () => setPicked(null),
    cancel: () => setPicked(null),
    selectAll: () =>
      setPicked((ids) =>
        books.length > 0 && books.every((book) => ids?.includes(book.id)) ? [] : books.map((book) => book.id),
      ),
    bind,
  };
}

/** The same book actions on every screen: marks, cover, shelf membership, and admin delete. */
export function useBookCommands(finish: () => void) {
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const [error, setError] = useState('');
  const [removeTargets, setRemoveTargets] = useState<SelectableBook[] | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<SelectableBook[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const covers = useCustomCover(setError);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['shelf'] });
    await queryClient.invalidateQueries({ queryKey: ['shelf-groups'] });
    await queryClient.invalidateQueries({ queryKey: ['library-books'] });
    await queryClient.invalidateQueries({ queryKey: ['library-files'] });
    await queryClient.invalidateQueries({ queryKey: ['library-browse'] });
    await queryClient.invalidateQueries({ queryKey: ['home'] });
    await queryClient.invalidateQueries({ queryKey: ['search'] });
    await queryClient.invalidateQueries({ queryKey: ['source-acquired'] });
    await queryClient.invalidateQueries({ queryKey: ['source-detail'] });
  };

  const mark = async (books: SelectableBook[], state: ReadingState | null) => {
    const targets = books.filter(onShelf);
    if (!targets.length) return;
    setError('');
    try {
      await Promise.all(targets.map((book) => runtime.api.setReadingStatus(book.id, state)));
      await invalidate();
      finish();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('shelf.action.markFailed'));
    }
  };

  const shelve = async (books: SelectableBook[], action: 'add' | 'remove') => {
    if (!books.length) return;
    setError('');
    try {
      const result = await runtime.api.browseBatchShelf({ bookIds: books.map((book) => book.id) }, action);
      await invalidate();
      notify(describeShelfAction(action, result), { kind: result.applied ? 'success' : 'error' });
      finish();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : t('sources.shelf.removeFailed', { action: SHELF_ACTION_LABELS[action] }),
      );
    }
  };

  const erase = async (books: SelectableBook[]) => {
    setError('');
    try {
      const ids = books.map((book) => book.id);
      const result = await runtime.api.deleteLibraryBooks(ids);
      const kept = new Set(result.failed.filter((item) => item.reason !== 'NOT_FOUND').map((item) => item.id));
      const gone = ids.filter((id) => !kept.has(id));
      if (gone.length) await runtime.offline.removeBooks(gone);
      await invalidate();
      finish();
      notify(
        result.deleted
          ? t('shelf.delete.done', { count: result.deleted }) +
              (result.failed.length ? t('shelf.delete.doneFailed', { count: result.failed.length }) : '')
          : t('shelf.delete.none'),
        { kind: result.deleted && !result.failed.length ? 'success' : 'error' },
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('shelf.delete.failed'));
    }
  };

  const menuFor = (book: SelectableBook): MenuItems => [
    ...(onShelf(book)
      ? READING_STATES.filter((state) => state !== book.readingState).map((state) => ({
          label: t('shelf.action.markAs', { status: READING_LABELS[state] }),
          onSelect: () => void mark([book], state),
        }))
      : []),
    onShelf(book) &&
      book.readingState && { label: t('shelf.action.clearMark'), onSelect: () => void mark([book], null) },
    // A local book's metadata and cover are shared, so only an administrator changes
    // them. A book from a book source stays the reader's.
    ...(admin || book.format === 'chapters'
      ? [{ label: t('shelf.action.editInfo'), onSelect: () => setEditingId(book.id) }, ...covers.menu(book)]
      : []),
    book.shelfState === 'off'
      ? { label: SHELF_ACTION_LABELS.add, onSelect: () => void shelve([book], 'add') }
      : { label: SHELF_ACTION_LABELS.remove, danger: true, onSelect: () => setRemoveTargets([book]) },
    admin && { label: t('shelf.action.delete'), danger: true, onSelect: () => setDeleteTargets([book]) },
  ];

  const actionsFor = (chosen: SelectableBook[]): SelectAction[] => {
    const present = chosen.filter(onShelf);
    const absent = chosen.filter((book) => book.shelfState === 'off');
    const one = chosen.length === 1 ? chosen[0] : undefined;
    return [
      {
        label: t('shelf.status.reading'),
        icon: 'book',
        disabled: !present.length,
        onSelect: () => void mark(present, 'reading'),
      },
      {
        label: t('shelf.status.want'),
        icon: 'bookmark',
        disabled: !present.length,
        onSelect: () => void mark(present, 'want'),
      },
      {
        label: t('shelf.status.finished'),
        icon: 'check',
        disabled: !present.length,
        onSelect: () => void mark(present, 'finished'),
      },
      {
        label: t('shelf.action.editInfo'),
        icon: 'edit',
        disabled: !one || (one.format !== 'chapters' && !admin),
        onSelect: () => {
          if (one) setEditingId(one.id);
        },
      },
      {
        label: t('shelf.action.setCover'),
        icon: 'upload',
        disabled: !one || (one.format !== 'chapters' && !admin) || covers.busy,
        onSelect: () => {
          if (one) covers.open(one);
        },
      },
      {
        label: t('shelf.action.clearMark'),
        icon: 'close',
        disabled: !present.length,
        onSelect: () => void mark(present, null),
      },
      {
        label: t('shelf.action.restoreCover'),
        icon: 'refresh',
        disabled: !one || !one.manualFields?.includes('cover') || covers.busy,
        onSelect: () => {
          if (one) void covers.clear(one.id);
        },
      },
      ...(absent.length
        ? [
            {
              label: SHELF_ACTION_LABELS.add,
              icon: 'plus' as const,
              disabled: false,
              onSelect: () => void shelve(absent, 'add'),
            },
          ]
        : []),
      {
        label: SHELF_ACTION_LABELS.remove,
        icon: 'eye-off',
        danger: true,
        disabled: !present.length,
        onSelect: () => setRemoveTargets(present),
      },
      ...(admin
        ? [
            {
              label: t('shelf.action.delete'),
              icon: 'trash' as const,
              danger: true,
              disabled: !chosen.length,
              onSelect: () => setDeleteTargets(chosen),
            },
          ]
        : []),
    ];
  };

  const ui: JSX.Element = (
    <>
      <FloatingNotice message={error} error />
      {covers.input}
      {covers.ui}
      {editingId && (
        <BookMetadataSheet
          bookId={editingId}
          onClose={() => setEditingId(null)}
          onSaved={() => {
            void invalidate();
          }}
        />
      )}
      {removeTargets && (
        <DialogView
          dialog={
            {
              kind: 'confirm',
              title: SHELF_ACTION_LABELS.remove,
              body:
                removeTargets.length === 1
                  ? t('shelf.remove.body', { title: removeTargets[0]?.title || t('common.untitled') })
                  : t('shelf.remove.bodyMany', { count: removeTargets.length }),
              resolve: (_answer: boolean) => undefined,
            } satisfies Dialog
          }
          destructive={SHELF_ACTION_LABELS.remove}
          onClose={(answer) => {
            const targets = removeTargets;
            setRemoveTargets(null);
            if (answer === true) void shelve(targets, 'remove');
          }}
        />
      )}
      {deleteTargets && (
        <DialogView
          dialog={
            {
              kind: 'confirm',
              title: t('shelf.action.delete'),
              body:
                deleteTargets.length === 1
                  ? t('shelf.delete.bodyOne', { title: deleteTargets[0]?.title || t('common.untitled') })
                  : t('shelf.delete.bodyMany', { count: deleteTargets.length }),
              resolve: (_answer: boolean) => undefined,
            } satisfies Dialog
          }
          destructive={t('shelf.action.delete')}
          onClose={(answer) => {
            const targets = deleteTargets;
            setDeleteTargets(null);
            if (answer === true) void erase(targets);
          }}
        />
      )}
    </>
  );

  return { covers, menuFor, actionsFor, ui };
}

export function BookSelectHead({
  allPicked,
  count,
  onAll,
  onCancel,
}: {
  allPicked: boolean;
  count: number;
  onAll(): void;
  onCancel(): void;
}) {
  return (
    <header className="shelf-head shelf-select-head">
      <button type="button" className="shelf-select-side" onClick={onAll}>
        {allPicked ? t('shelf.select.clearAll') : t('shelf.select.all')}
      </button>
      <div className="shelf-select-title">
        <strong>{t('shelf.select.title')}</strong>
        <span>{t('shelf.select.count', { count })}</span>
      </div>
      <button type="button" className="shelf-select-side" onClick={onCancel}>
        {t('common.action.cancel')}
      </button>
    </header>
  );
}

export function BookSelectBar({ actions }: { actions: SelectAction[] }) {
  // Cover the phone tab bar while selecting: the toolbar sits at the same bottom
  // edge, and the nav must not accept taps or route changes underneath it.
  useEffect(() => {
    document.body.dataset['bookSelecting'] = 'true';
    const nav = document.querySelector('.app-nav');
    if (nav instanceof HTMLElement) {
      nav.setAttribute('inert', '');
      nav.setAttribute('aria-hidden', 'true');
    }
    return () => {
      delete document.body.dataset['bookSelecting'];
      if (nav instanceof HTMLElement) {
        nav.removeAttribute('inert');
        nav.removeAttribute('aria-hidden');
      }
    };
  }, []);
  return (
    <div className="shelf-select-bar" role="toolbar" aria-label={t('shelf.select.toolbar')}>
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          className="shelf-select-action"
          data-danger={action.danger ? 'true' : undefined}
          disabled={action.disabled}
          onClick={action.onSelect}
        >
          <Icon name={action.icon} size={24} />
          <span>{action.label}</span>
        </button>
      ))}
    </div>
  );
}
