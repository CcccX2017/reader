import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type JSX } from 'react';
import type { Book, BookListPage, ContinueReadingItem } from '../../api/types.ts';
import { useRuntime } from '../../app/providers/runtime-context.tsx';
import type { MenuItems } from '../../ui/action-menu.tsx';
import { ChangeCoverSheet, type CoverBook } from '../../ui/change-cover-sheet.tsx';
import { DialogView, type Dialog } from '../../ui/dialog.tsx';
import { rememberCover } from './cover-cache.ts';
import { t } from '../../shared/i18n/index.ts';

/**
 * Sets or restores one book's cover from the ⋯ menu.
 *
 * "设置封面" opens a short choice: a local image, an http(s) URL the server
 * downloads, or a cover found on a book source. The file picker still has to
 * open inside the menu/choice click so the browser allows it.
 */
export function useCustomCover(onError: (message: string) => void, onChanged?: (book?: Book) => void) {
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const bookRef = useRef<CoverBook | null>(null);
  const [busy, setBusy] = useState(false);
  const [chooser, setChooser] = useState(false);
  const [urlAsk, setUrlAsk] = useState(false);
  const [sourceBook, setSourceBook] = useState<CoverBook | null>(null);

  const show = (book: Book, file?: Blob) => {
    if (file && book.coverUrl) rememberCover(runtime.api, book.coverUrl, file);
    const merge = <T extends { id: string }>(item: T): T =>
      item.id === book.id ? { ...item, coverUrl: book.coverUrl, manualFields: book.manualFields } : item;
    const pages = (data: unknown): unknown => {
      if (!data || typeof data !== 'object' || !Array.isArray((data as BookListPage).items)) return data;
      const page = data as BookListPage;
      return { ...page, items: page.items.map(merge) };
    };
    queryClient.setQueriesData({ queryKey: ['shelf'] }, pages);
    queryClient.setQueriesData({ queryKey: ['library-books'] }, pages);
    queryClient.setQueriesData({ queryKey: ['search', 'books'] }, pages);
    queryClient.setQueriesData({ queryKey: ['home', 'reading'] }, (data: unknown) =>
      Array.isArray(data) ? (data as ContinueReadingItem[]).map(merge) : data,
    );
  };

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['shelf'] });
    await queryClient.invalidateQueries({ queryKey: ['library-books'] });
    await queryClient.invalidateQueries({ queryKey: ['search'] });
    await queryClient.invalidateQueries({ queryKey: ['home'] });
  };

  /** Opens the local / URL / book-source choice for one book. */
  const open = (book: CoverBook) => {
    bookRef.current = book;
    setChooser(true);
  };

  const pickFile = () => {
    inputRef.current?.click();
  };

  const upload = async (file: File | undefined) => {
    const id = bookRef.current?.id;
    if (!file || !id) return;
    setBusy(true);
    onError('');
    try {
      const { book } = await runtime.api.setBookCover(id, file);
      show(book, file);
      onChanged?.(book);
    } catch (error) {
      onError(error instanceof Error ? error.message : t('shelf.cover.updateFailed'));
    } finally {
      setBusy(false);
    }
  };

  const applyUrl = async (url: string) => {
    const id = bookRef.current?.id;
    const trimmed = url.trim();
    if (!id || !trimmed) return;
    setBusy(true);
    onError('');
    try {
      const { book } = await runtime.api.setBookCoverFromUrl(id, trimmed);
      show(book);
      onChanged?.(book);
    } catch (error) {
      onError(error instanceof Error ? error.message : t('shelf.cover.updateFailed'));
    } finally {
      setBusy(false);
    }
  };

  const clear = async (id: string) => {
    setBusy(true);
    onError('');
    try {
      const { book } = await runtime.api.clearBookCover(id);
      show(book);
      onChanged?.(book);
    } catch (error) {
      onError(error instanceof Error ? error.message : t('shelf.cover.restoreFailed'));
    } finally {
      setBusy(false);
    }
  };

  const input: JSX.Element = (
    <input
      ref={inputRef}
      hidden
      type="file"
      accept="image/jpeg,image/png,image/gif,image/webp"
      aria-label={t('shelf.cover.pickFile')}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        void upload(file);
      }}
    />
  );

  const ui: JSX.Element = (
    <>
      {chooser && (
        <DialogView
          dialog={
            {
              kind: 'pick',
              title: t('shelf.action.setCover'),
              options: [
                { value: 'file', label: t('shelf.cover.local') },
                { value: 'url', label: t('shelf.cover.url') },
                { value: 'source', label: t('shelf.cover.source') },
              ],
              resolve: (_value: string | null) => undefined,
            } satisfies Dialog
          }
          destructive=""
          onClose={(answer) => {
            setChooser(false);
            if (answer === 'file') pickFile();
            else if (answer === 'url') setUrlAsk(true);
            else if (answer === 'source' && bookRef.current) setSourceBook(bookRef.current);
          }}
        />
      )}
      {urlAsk && (
        <DialogView
          dialog={
            {
              kind: 'prompt',
              title: t('shelf.cover.urlTitle'),
              value: '',
              resolve: (_value: string | null) => undefined,
            } satisfies Dialog
          }
          destructive=""
          onClose={(answer) => {
            setUrlAsk(false);
            if (typeof answer === 'string' && answer.trim()) void applyUrl(answer);
          }}
        />
      )}
      {sourceBook && (
        <ChangeCoverSheet
          book={sourceBook}
          onClose={() => setSourceBook(null)}
          onChanged={() => {
            void refresh();
            onChanged?.();
          }}
        />
      )}
    </>
  );

  const menu = (book: CoverBook): MenuItems => [
    { label: t('shelf.action.setCover'), disabled: busy, onSelect: () => open(book) },
    book.manualFields?.includes('cover')
      ? { label: t('shelf.action.restoreOriginalCover'), disabled: busy, onSelect: () => void clear(book.id) }
      : undefined,
  ];

  return { input, ui, menu, busy, open, pick: open, clear };
}
