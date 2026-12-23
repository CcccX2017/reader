import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type JSX } from 'react';
import type { Book, BookListPage, ContinueReadingItem } from '../../api/types.ts';
import { useRuntime } from '../../app/providers/runtime-context.tsx';
import type { MenuItems } from '../../ui/action-menu.tsx';
import { Button } from '../../ui/toolkit.tsx';
import { Sheet } from '../../ui/sheet.tsx';
import { t } from '../../shared/i18n/index.ts';

export interface EditableBook {
  id: string;
  title: string;
  author?: string;
  description?: string;
  manualFields?: string[];
}

/**
 * Edits a novel's title, author and blurb from the ⋯ menu.
 *
 * Filename parsing deliberately leaves author empty when unsure; this is the
 * place the reader fills it in. Writes go to the manual override layer, so a
 * later scan cannot wipe them.
 */
export function useBookMetadata(onError: (message: string) => void, onChanged?: (book: Book) => void) {
  const runtime = useRuntime();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<EditableBook | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    setTitle(target.title);
    setAuthor(target.author ?? '');
    setDescription(target.description ?? '');
  }, [target]);

  const show = (book: Book) => {
    const merge = <T extends { id: string }>(item: T): T =>
      item.id === book.id
        ? {
            ...item,
            title: book.title,
            author: book.author,
            description: book.description,
            manualFields: book.manualFields,
          }
        : item;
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

  const open = (book: EditableBook) => {
    setTarget(book);
    onError('');
  };

  const close = () => {
    if (busy) return;
    setTarget(null);
  };

  const save = async () => {
    if (!target || busy) return;
    const nextTitle = title.trim();
    if (!nextTitle) {
      onError(t('reader.metadata.titleRequired'));
      return;
    }
    const nextAuthor = author.trim();
    const nextDescription = description.trim();
    const patch: { title?: string; author?: string; description?: string } = {};
    if (nextTitle !== target.title) patch.title = nextTitle;
    if (nextAuthor !== (target.author ?? '').trim()) patch.author = nextAuthor;
    if (nextDescription !== (target.description ?? '').trim()) patch.description = nextDescription;
    if (!Object.keys(patch).length) {
      setTarget(null);
      return;
    }
    setBusy(true);
    onError('');
    try {
      const { book } = await runtime.api.patchBookMetadata(target.id, patch);
      show(book);
      onChanged?.(book);
      setTarget(null);
    } catch (error) {
      onError(error instanceof Error ? error.message : t('common.saveFailedRetry'));
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void save();
  };

  const clearField = async (field: 'title' | 'author' | 'description') => {
    if (!target || busy) return;
    setBusy(true);
    onError('');
    try {
      const { book } = await runtime.api.clearBookMetadataField(target.id, field);
      show(book);
      onChanged?.(book);
      setTarget({
        id: book.id,
        title: book.title,
        author: book.author,
        description: book.description,
        manualFields: book.manualFields,
      });
      setTitle(book.title);
      setAuthor(book.author);
      setDescription(book.description);
    } catch (error) {
      onError(error instanceof Error ? error.message : t('common.restoreFailedRetry'));
    } finally {
      setBusy(false);
    }
  };

  const menu = (book: EditableBook): MenuItems => [
    { label: t('reader.metadata.title'), disabled: busy, onSelect: () => open(book) },
  ];

  const ui: JSX.Element | null = target ? (
    <Sheet
      title={t('reader.metadata.title')}
      busy={busy}
      onClose={close}
      initialFocus={`[aria-label="${t('reader.metadata.field.author')}"]`}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            {t('common.action.cancel')}
          </Button>
          <Button className="primary" disabled={busy} onClick={() => void save()}>
            {busy ? t('sources.saving') : t('common.action.save')}
          </Button>
        </>
      }
    >
      <form className="sheet-form" onSubmit={onSubmit}>
        <p className="sheet-text">{t('shelf.metadata.note')}</p>
        <label className="sheet-field">
          {t('reader.metadata.field.title')}
          <input
            aria-label={t('reader.metadata.field.title')}
            value={title}
            required
            disabled={busy}
            maxLength={500}
            onInput={(event) => setTitle(event.currentTarget.value)}
          />
        </label>
        {target.manualFields?.includes('title') && (
          <Button type="button" disabled={busy} onClick={() => void clearField('title')}>
            {t('shelf.metadata.restoreTitle')}
          </Button>
        )}
        <label className="sheet-field">
          {t('reader.metadata.field.author')}
          <input
            aria-label={t('reader.metadata.field.author')}
            value={author}
            disabled={busy}
            maxLength={500}
            placeholder={t('shelf.metadata.authorPlaceholder')}
            onInput={(event) => setAuthor(event.currentTarget.value)}
          />
        </label>
        {target.manualFields?.includes('author') && (
          <Button type="button" disabled={busy} onClick={() => void clearField('author')}>
            {t('shelf.metadata.restoreAuthor')}
          </Button>
        )}
        <label className="sheet-field">
          {t('reader.metadata.field.description')}
          <textarea
            aria-label={t('reader.metadata.field.description')}
            value={description}
            disabled={busy}
            maxLength={8000}
            rows={6}
            placeholder={t('shelf.metadata.descriptionPlaceholder')}
            onInput={(event) => setDescription(event.currentTarget.value)}
          />
        </label>
        {target.manualFields?.includes('description') && (
          <Button type="button" disabled={busy} onClick={() => void clearField('description')}>
            {t('shelf.metadata.restoreDescription')}
          </Button>
        )}
      </form>
    </Sheet>
  ) : null;

  return { ui, menu, busy, open };
}
