import { useMediaQuery } from '../../../shared/ui/use-media-query.ts';
import { describeError } from '../../../api/errors.ts';
import { useQueryClient } from '@tanstack/react-query';
import { coverTint } from '../../../ui/cover-tint.ts';
import { BookGridSkeleton } from '../../../ui/book-grid-skeleton.tsx';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { LIBRARY_PATH } from '../../../shared/library-link.ts';
import { useScrollMemory } from '../../../shared/ui/use-scroll-memory.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Book, ContinueReadingItem, ReadingState } from '../../../api/types.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useSettingsStore } from '../../../shared/stores/settings.store.ts';
import { useShelf, useShelfGroups, type ShelfFilters } from '../queries/shelf.queries.ts';
import { SHELF_SORTS, ShelfSettingsSheet } from '../../../ui/shelf-settings.tsx';
import { IconButton, Callout, Icon } from '../../../ui/toolkit.tsx';
import { DialogView, type Dialog } from '../../../ui/dialog.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { useSwipeTabs } from '../../../shared/ui/use-swipe-tabs.ts';
import { usePullToRefresh } from '../../../shared/ui/use-pull-to-refresh.ts';
import { syncLibraryOnce } from '../../../shared/library/sync-library.ts';
import { PullRefreshIndicator } from '../../../ui/pull-refresh.tsx';
import { Pager } from '../../../ui/pager.tsx';
import { type MenuItems } from '../../../ui/action-menu.tsx';
import {
  CoverCheck,
  useCoverActions,
  useCoarsePointer,
  usePickingCard,
  type Picking,
} from '../../../ui/cover-actions.tsx';
import { cachedCover, storeCoverObjectUrl } from '../cover-cache.ts';
import { BookSelectBar, BookSelectHead, READING_STATES, useBookCommands, useBookPicking } from '../book-selection.tsx';
import { useI18n, type MessageKey } from '../../../shared/i18n/index.ts';

export function useCover(
  api: ReturnType<typeof useRuntime>['api'],
  coverUrl: string | null | undefined,
): string | null {
  const [src, setSrc] = useState<string | null>(() => (coverUrl ? (cachedCover(api, coverUrl) ?? null) : null));
  const [seen, setSeen] = useState(coverUrl);
  // A just-uploaded file is already in the cache under the new address. Reading it
  // while rendering keeps the cover from flashing back to the placeholder.
  if (coverUrl !== seen) {
    setSeen(coverUrl);
    setSrc(coverUrl ? (cachedCover(api, coverUrl) ?? null) : null);
  }
  useEffect(() => {
    if (!coverUrl || cachedCover(api, coverUrl)) return;
    let live = true;
    void api
      .coverBytes(coverUrl)
      .then((bytes) => {
        const objectUrl = URL.createObjectURL(
          new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
            type: 'image/jpeg',
          }),
        );
        storeCoverObjectUrl(api, coverUrl, objectUrl);
        if (live) setSrc(objectUrl);
      })
      .catch(() => {
        if (live) setSrc(null);
      });
    return () => {
      live = false;
    };
  }, [api, coverUrl]);
  return src;
}

export function BookCard({
  book,
  showAuthor,
  showProgress,
  menu,
  picking,
}: {
  book: Book | ContinueReadingItem;
  showAuthor: boolean;
  showProgress: boolean;
  menu?: MenuItems;
  /** Phone selection. Absent on a pointer, which keeps the corner menu. */
  picking?: Picking;
}) {
  const runtime = useRuntime();
  const { t } = useI18n();
  const src = useCover(runtime.api, book.coverUrl);
  const progress = 'percentage' in book ? book.percentage : runtime.offline?.progressFor(book.id)?.percentage;
  const actions = useCoverActions(book.title || t('common.untitled'), picking ? undefined : menu);
  const cardPick = usePickingCard(picking);
  const selected = picking ? cardPick.selected : actions.selected;
  return (
    <div
      className="book-card"
      {...(picking ? cardPick.props : { ...actions.hold, 'data-selected': selected ? ('true' as const) : undefined })}
    >
      <Link
        className="book-open"
        aria-label={`${book.title} ${book.author ?? ''}`.trim()}
        to={`/book/${encodeURIComponent(book.id)}`}
      >
        <div className="cover">
          {src ? (
            <img src={src} alt="" draggable={false} />
          ) : (
            <div className="placeholder" style={coverTint(book.title || '')}>
              {book.title || t('shelf.book.noCover')}
            </div>
          )}
          <span className="format-badge">
            {book.format === 'chapters' ? t('shelf.book.serial') : book.format || t('shelf.book.book')}
          </span>
          {cardPick.mark ?? (selected && <CoverCheck />)}
          {showProgress && progress !== undefined && progress > 0 && (
            <div className="cover-progress">
              <span style={{ width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%` }} />
            </div>
          )}
        </div>
        <div className="title">{book.title || t('common.untitled')}</div>
        {showAuthor && <div className="author">{book.author || t('shelf.book.unknownAuthor')}</div>}
      </Link>
      {'readingState' in book && book.readingState && (
        <span className="book-state" data-state={book.readingState}>
          {t(readingLabels[book.readingState])}
        </span>
      )}
      {!picking && actions.menu}
      {!picking && actions.sheet}
    </div>
  );
}

const readingLabels: Record<ReadingState, Extract<MessageKey, `shelf.status.${ReadingState}`>> = {
  reading: 'shelf.status.reading',
  want: 'shelf.status.want',
  finished: 'shelf.status.finished',
};
const isReadingState = (value: string | null): value is ReadingState => READING_STATES.includes(value as ReadingState);

export function ShelfPage() {
  const runtime = useRuntime();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const settings = useSettingsStore((state) => state.settings);
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  // The URL is the source of truth (docs/ui.md §3.5): back/forward and the nav's plain
  // `#/shelf` link must change what is shown, so nothing here is read once at mount.
  const sortParam = params.get('sort');
  const sort: typeof settings.shelfSort = SHELF_SORTS.some((option) => option.value === sortParam)
    ? (sortParam as typeof settings.shelfSort)
    : settings.shelfSort;
  const queryText = params.get('q')?.trim() ?? '';
  const [search, setSearch] = useState(queryText);
  useEffect(() => {
    setSearch(queryText);
  }, [queryText]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const navigate = useNavigate();
  const [groupsOpen, setGroupsOpen] = useState(false);
  // 在读 / 想读 / 已读 and one 分组 (a series or a tag), all in the URL like the page and sort.
  const status = isReadingState(params.get('status')) ? (params.get('status') as ReadingState) : undefined;
  const series = params.get('series') || undefined,
    tag = series ? undefined : params.get('tag') || undefined;
  const filters: ShelfFilters = {
    ...(status ? { status } : {}),
    ...(series ? { series } : {}),
    ...(tag ? { tag } : {}),
  };
  const filtered = !!(status || series || tag);
  const groups = useShelfGroups(groupsOpen);
  const query = useShelf(page, sort, queryText, filters);
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.pageSize)) : 1;
  const cards = useMemo(() => query.data?.items ?? [], [query.data]);
  useEffect(() => {
    void runtime.updateSettings({ shelfSort: sort });
  }, [runtime, sort]);
  // Every navigation keeps what it does not change; a new filter or query starts at page 1.
  // Back from a book returns to the cover it was opened from; a new page, sort or filter
  // chosen here is a new list and starts where the page puts it (ui.md §3.5).
  const location = useLocation();
  const head = useRef<HTMLElement>(null);
  const skipRestore = useScrollMemory(
    head,
    (runtime.api.currentSession()?.user.id ?? '') + '\0' + location.pathname + location.search,
    query.data !== undefined,
    '#shelf-scroll',
  );
  const go = (
    next: {
      q?: string;
      sort?: typeof sort;
      page?: number;
      status?: ReadingState | null;
      series?: string | null;
      tag?: string | null;
    },
    replace = false,
  ) => {
    const q = next.q ?? queryText,
      nextStatus = next.status === undefined ? status : (next.status ?? undefined);
    const nextSeries = next.series === undefined ? series : (next.series ?? undefined),
      nextTag = next.tag === undefined ? tag : (next.tag ?? undefined);
    skipRestore();
    setParams(
      {
        ...(q ? { q } : {}),
        sort: next.sort ?? sort,
        page: String(next.page ?? 1),
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextSeries ? { series: nextSeries } : nextTag ? { tag: nextTag } : {}),
      },
      { replace },
    );
  };
  // A bookmarked page past the end, or removing the last book of the last page, clamps
  // to the last real page instead of drawing the empty-shelf state.
  useEffect(() => {
    if (query.data && page > pages) go({ page: pages }, true);
  });
  const onSort = (value: string) => go({ sort: value as typeof sort });
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    go({ q: search.trim() });
  };
  const clearSearch = () => {
    setSearch('');
    go({ q: '' });
  };
  const clearFilters = () => go({ status: null, series: null, tag: null });
  // On a phone the status chips are also a swipe apart: 全部 · 在读 · 想读 · 已读.
  const swipe = useSwipeTabs<HTMLDivElement>((direction) => {
    const order = [null, ...READING_STATES] as const;
    const next = order[order.indexOf(status ?? null) + (direction === 'next' ? 1 : -1)];
    if (next === undefined) return false;
    go({ status: next });
    return true;
  });
  const onRefresh = useCallback(() => syncLibraryOnce(runtime.api, queryClient), [runtime.api, queryClient]);
  const pull = usePullToRefresh(onRefresh);
  // Events on the chrome (title / search / filters); scrollTop comes from the book pane.
  const setSurface = useCallback(
    (element: HTMLDivElement | null) => {
      swipe(element);
      pull.ref(element);
    },
    [swipe, pull.ref],
  );
  const coarse = useCoarsePointer();
  const picking = useBookPicking(cards, `${page}|${sort}|${queryText}|${status ?? ''}|${series ?? ''}|${tag ?? ''}`);
  const commands = useBookCommands(picking.finish);
  const groupOptions = [
    { value: '', label: t('shelf.allBooks') },
    ...(groups.data?.series ?? []).map((value) => ({
      value: 'series:' + value,
      label: t('shelf.group.series', { name: value }),
    })),
    ...(groups.data?.tags ?? []).map((value) => ({
      value: 'tag:' + value,
      label: t('shelf.group.tag', { name: value }),
    })),
  ];
  const groupLabel = series
    ? t('shelf.group.series', { name: series })
    : tag
      ? t('shelf.group.tag', { name: tag })
      : '';
  const subtitle = queryText
    ? query.data?.total
      ? t('shelf.subtitle.matches', { query: queryText, count: query.data.total })
      : t('shelf.subtitle.noMatch', { query: queryText })
    : t('shelf.subtitle.default'); // count and sort live in the toolbar above the grid; saying them twice is noise
  const densityLabel = t(
    settings.shelfDensity === 'compact'
      ? 'shelf.density.compact'
      : settings.shelfDensity === 'comfortable'
        ? 'shelf.density.comfortable'
        : 'shelf.density.standard',
  );
  // On a phone the two ways out to more books sit in the title row: as a row of their
  // own they pushed the first cover a third of the way down the screen (ui.md §3.4).
  const phone = useMediaQuery('(max-width: 700px)');
  const openedFrom = location.pathname + location.search;
  const discover = (
    <nav
      className="collection-links shelf-links"
      aria-label={t('shelf.discover')}
      aria-hidden={picking.active || undefined}
      inert={picking.active || undefined}
    >
      <Link
        className="button collection-link"
        to={LIBRARY_PATH}
        state={{ returnTo: openedFrom }}
        tabIndex={picking.active ? -1 : undefined}
      >
        <Icon name="library" size={18} />
        <span>{t('nav.title.library')}</span>
        <Icon name="chevron-right" />
      </Link>
      <Link
        className="button collection-link"
        to="/sources"
        state={{ returnTo: openedFrom }}
        tabIndex={picking.active ? -1 : undefined}
      >
        <Icon name="search" size={18} />
        <span>{t('nav.title.sources')}</span>
        <Icon name="chevron-right" />
      </Link>
    </nav>
  );
  return (
    <div className="shelf-screen shelf-host">
      <div ref={setSurface} className="shelf">
        <PullRefreshIndicator distance={pull.distance} refreshing={pull.refreshing} armed={pull.armed} />
        {/* Keep the browsing head in layout; overlay the select head so the grid does not jump. */}
        <div className="select-head-slot">
          <header
            className="shelf-head"
            data-picking-hidden={picking.active ? 'true' : undefined}
            aria-hidden={picking.active || undefined}
            inert={picking.active || undefined}
          >
            <div className="shelf-head-text">
              <h1 className="shelf-title">{queryText ? t('shelf.filterResults') : t('shelf.title')}</h1>
              <p className="shelf-subtitle muted">{subtitle}</p>
            </div>
            <div className="shelf-head-actions">
              {phone && discover}
              <IconButton
                icon="tune"
                label={t('shelf.settingsLabel', { density: densityLabel })}
                onClick={() => setSettingsOpen(true)}
              />
            </div>
          </header>
          {picking.active && (
            <BookSelectHead
              allPicked={picking.allPicked}
              count={picking.count}
              onAll={picking.selectAll}
              onCancel={picking.cancel}
            />
          )}
        </div>
        <div className="shelf-discovery" data-picking={picking.active ? 'true' : undefined}>
          {/* Keep the links in layout while picking: unmounting them jumps the grid under the finger. */}
          {!phone && discover}
          <form className="shelf-search" role="search" onSubmit={onSearch}>
            <Icon name="search" size={18} className="search-glyph" />
            <input
              type="search"
              aria-label={t('shelf.search.label')}
              placeholder={t('shelf.search.placeholder')}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
            {search && (
              <button type="button" className="search-clear" aria-label={t('shelf.search.clear')} onClick={clearSearch}>
                <Icon name="close" />
              </button>
            )}
          </form>
        </div>
        {/* Title / search / filters stay put; only the book pane scrolls. */}
        <section className="shelf-section" aria-label={queryText ? t('shelf.filterResults') : t('shelf.allBooks')}>
          <div className="shelf-filters">
            <div className="shelf-status" role="group" aria-label={t('shelf.status.label')}>
              <button type="button" className="chip" aria-pressed={!status} onClick={() => go({ status: null })}>
                {t('common.action.viewAll')}
              </button>
              {READING_STATES.map((state) => (
                <button
                  key={state}
                  type="button"
                  className="chip"
                  aria-pressed={status === state}
                  onClick={() => go({ status: state })}
                >
                  {t(readingLabels[state])}
                </button>
              ))}
            </div>
            {groupLabel ? (
              <button
                type="button"
                className="chip shelf-group-active"
                aria-pressed="true"
                aria-label={t('shelf.group.activeLabel', { group: groupLabel })}
                onClick={() => go({ series: null, tag: null })}
              >
                {groupLabel}
                <Icon name="close" />
              </button>
            ) : (
              <button
                type="button"
                className="chip shelf-group"
                aria-haspopup="dialog"
                onClick={() => setGroupsOpen(true)}
              >
                {t('shelf.group.title')}
              </button>
            )}
          </div>
          {!query.isPending && (cards.length > 0 || queryText || filtered) && (
            <div className="shelf-toolbar">
              <span className="shelf-count muted">
                {t(queryText ? 'shelf.count.found' : 'shelf.count.total', { count: query.data?.total ?? 0 })}
              </span>
              <div className="shelf-sort" role="group" aria-label={t('shelf.sort.label')}>
                {SHELF_SORTS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className="chip"
                    aria-pressed={option.value === sort}
                    onClick={() => onSort(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div
            ref={(element) => {
              head.current = element;
              pull.scrollRef(element);
            }}
            id="shelf-scroll"
            className="shelf-scroll"
            data-selecting={picking.active ? 'true' : undefined}
          >
            {query.isPending && (
              <>
                <FloatingNotice message={t('shelf.loading')} busy />
                <BookGridSkeleton density={settings.shelfDensity} />
              </>
            )}
            {query.error && (
              <Callout
                tone="error"
                title={t('shelf.loadFailed')}
                action={{ label: t('common.action.retry'), onClick: () => void query.refetch() }}
              >
                {describeError(query.error)}
              </Callout>
            )}
            {query.data && cards.length === 0 && filtered && !queryText && (
              <div className="empty-state collection-empty">
                <Icon name="book" className="empty-glyph" />
                <p>{status ? t('shelf.empty.status', { status: t(readingLabels[status]) }) : t('shelf.empty.group')}</p>
                <p className="muted">{status === 'want' ? t('shelf.empty.wantHint') : t('shelf.empty.groupHint')}</p>
                <div className="empty-actions">
                  <button type="button" className="button" onClick={clearFilters}>
                    {t('shelf.empty.viewAll')}
                  </button>
                </div>
              </div>
            )}
            {query.data && cards.length === 0 && !(filtered && !queryText) && (
              <div className="empty-state collection-empty">
                <Icon name="book" className="empty-glyph" />
                <p>{queryText ? t('shelf.empty.noMatch') : t('shelf.empty.title')}</p>
                <p className="muted">{queryText ? t('shelf.empty.noMatchHint') : t('shelf.empty.hint')}</p>
                <div className="empty-actions">
                  {queryText ? (
                    <button type="button" className="button" onClick={clearSearch}>
                      {t('shelf.search.clear')}
                    </button>
                  ) : (
                    <>
                      <Link className="button primary" to="/sources" state={{ returnTo: openedFrom }}>
                        <Icon name="search" size={16} />
                        {t('shelf.empty.findBooks')}
                      </Link>
                      <Link className="button" to={LIBRARY_PATH} state={{ returnTo: openedFrom }}>
                        <Icon name="library" size={16} />
                        {t('shelf.empty.openLibrary')}
                      </Link>
                    </>
                  )}
                </div>
              </div>
            )}
            {cards.length > 0 && (
              <div
                className="book-grid"
                data-density={settings.shelfDensity}
                data-show-author={String(settings.shelfShowAuthor)}
                data-show-progress={String(settings.shelfShowProgress)}
              >
                {cards.map((book) => (
                  <BookCard
                    key={book.id}
                    book={book}
                    showAuthor={settings.shelfShowAuthor}
                    showProgress={settings.shelfShowProgress}
                    {...(coarse ? { picking: picking.bind(book) } : { menu: commands.menuFor(book) })}
                  />
                ))}
              </div>
            )}
            {query.data && pages > 1 && (
              <Pager
                className="shelf-pager"
                page={Math.min(page, pages)}
                pageCount={pages}
                busy={query.isFetching}
                onGo={(next) => go({ page: next })}
              />
            )}
          </div>
        </section>
      </div>
      {picking.active && <BookSelectBar actions={commands.actionsFor(picking.chosen)} />}
      {commands.ui}
      {settingsOpen && (
        <ShelfSettingsSheet
          settings={settings}
          onPatch={(patch) => {
            void runtime.updateSettings(patch);
          }}
          onClose={() => setSettingsOpen(false)}
          onOpenExternalReader={() => {
            setSettingsOpen(false);
            navigate('/me/opds', { state: { returnTo: '/shelf' } });
          }}
        />
      )}
      {groupsOpen && (
        <DialogView
          dialog={
            {
              kind: 'pick',
              title: groups.isPending
                ? t('shelf.group.loading')
                : groups.error
                  ? t('shelf.group.failed')
                  : t('shelf.group.title'),
              options: groupOptions,
              resolve: (_value: string | null) => undefined,
            } satisfies Dialog
          }
          destructive=""
          onClose={(answer) => {
            setGroupsOpen(false);
            if (typeof answer !== 'string') return;
            if (answer === '') go({ series: null, tag: null });
            else if (answer.startsWith('series:')) go({ series: answer.slice(7), tag: null });
            else if (answer.startsWith('tag:')) go({ tag: answer.slice(4), series: null });
          }}
        />
      )}
    </div>
  );
}
