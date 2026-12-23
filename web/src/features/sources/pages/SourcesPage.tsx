import { Select } from '../../../ui/select.tsx';
import { describeError } from '../../../api/errors.ts';
import { Icon } from '../../../ui/icon.tsx';
import { Sheet } from '../../../ui/sheet.tsx';
import { ActionMenu } from '../../../ui/action-menu.tsx';
import { notify } from '../../../ui/notifications.ts';
import { LazyCover } from '../../../ui/lazy-cover.tsx';
import { SourceExplore } from '../components/SourceExplore.tsx';
import { Button, Callout, IconTextButton } from '../../../ui/toolkit.tsx';
import { SourcesHeader } from '../components/SourcesHeader.tsx';
import { SourceBookDetailSheet } from '../components/SourceBookDetailSheet.tsx';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ExtensionField, SourceEntry, SourcePage } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { mergePages } from './SourceCatalogPage.tsx';
import { SearchableSelect } from '../../../ui/searchable-select.tsx';
import { groupSourceResults } from '../../../ui/source-results.ts';
import { PluginManager } from '../components/PluginManager.tsx';
import { useMediaQuery } from '../../../shared/ui/use-media-query.ts';
import { usePullToRefresh } from '../../../shared/ui/use-pull-to-refresh.ts';
import { PullRefreshIndicator } from '../../../ui/pull-refresh.tsx';
import { newId } from '../../../core/id.ts';
import { describeShelfAction, SHELF_ACTION_LABELS } from '../../../ui/shelf-membership.ts';
import { formatApiError, formatDateTime, useI18n } from '../../../shared/i18n/index.ts';

/** Local books already have a library cover URL; chapter sources expose a coverRef. */
const sourceCoverUrl = (sourceId: string, entry: SourceEntry) =>
  entry.coverUrl ??
  (entry.coverRef
    ? `/api/v1/sources/${encodeURIComponent(sourceId)}/cover?entryRef=${encodeURIComponent(entry.ref)}&coverRef=${encodeURIComponent(entry.coverRef)}`
    : null);

/** One screenful of search hits; further pages come from 加载更多 / scroll. */
const SEARCH_PAGE_SIZE = 10;

type SourceTab = 'search' | 'explore' | 'sources' | 'updates' | 'plugins';
const SOURCE_TABS: SourceTab[] = ['search', 'explore', 'sources', 'updates', 'plugins'];
type SearchState = 'idle' | 'searching' | 'stopped' | 'complete' | 'error' | 'limited';

export function SourcesPage() {
  const runtime = useRuntime();
  const navigate = useNavigate();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  // /sources/plugins opens the hub on its 插件管理 tab.
  // The tab is part of the URL (?tab=), so back from a source's editor or a reload
  // returns to it; /sources/plugins stays the plugins tab's own address.
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const pluginsPath = location.pathname === '/sources/plugins';
  const returnTo = location.state?.returnTo;
  const back =
    typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/shelf';
  const requested = params.get('tab') as SourceTab | null;
  const tab: SourceTab = requested && SOURCE_TABS.includes(requested) ? requested : pluginsPath ? 'plugins' : 'search';
  const setTab = (next: SourceTab) =>
    setParams(
      (previous) => {
        const merged = new URLSearchParams(previous);
        if (next === 'search' && !pluginsPath) merged.delete('tab');
        else merged.set('tab', next);
        return merged;
      },
      { replace: true, state: location.state },
    );
  // A link may name the source and the keyword (?source=&q=): 书库's search arrives this way.
  const [sourceId, setSourceId] = useState(() => params.get('source') ?? '');
  const linkedQuery = useRef(params.get('q')?.trim() ?? '');
  const [keyword, setKeyword] = useState('');
  const [catalogPage, setCatalogPage] = useState<SourcePage>();
  const [catalogError, setCatalogError] = useState('');
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogFilters, setCatalogFilters] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<SourceEntry | null>(null);
  const [searchState, setSearchState] = useState<SearchState>('idle');
  const [visibleCount, setVisibleCount] = useState(SEARCH_PAGE_SIZE);
  const [resultGroupKey, setResultGroupKey] = useState<string | null>(null);
  const [resultGroupQuery, setResultGroupQuery] = useState('');
  const [sourceNameQuery, setSourceNameQuery] = useState('');
  const [acquired, setAcquired] = useState<{ id: string; ref: string; title: string } | null>(null);
  const [acquiredByRef, setAcquiredByRef] = useState<Record<string, string>>({});
  const [removedRefs, setRemovedRefs] = useState<Set<string>>(() => new Set());
  const [removingBookId, setRemovingBookId] = useState<string | null>(null);
  const searchSession = useRef<string | null>(null);
  const searchRequest = useRef<{ query: string; filters: Record<string, string> } | null>(null);
  const searchRun = useRef<AbortController | null>(null);
  const catalogEpoch = useRef(0);
  const loadMoreSentinel = useRef<HTMLDivElement | null>(null);
  const resultsScroll = useRef<HTMLDivElement | null>(null);
  const phone = useMediaQuery('(max-width: 700px)');
  const sources = useQuery({ queryKey: ['sources', runtime.api.baseUrl], queryFn: () => runtime.api.sources() });
  const types = useQuery({
    queryKey: ['source-types', runtime.api.baseUrl],
    queryFn: () => runtime.api.sourceTypes(),
    staleTime: 300_000,
  });
  const subscriptions = useQuery({
    queryKey: ['subscriptions', runtime.api.baseUrl],
    queryFn: () => runtime.api.subscriptions(),
    enabled: tab === 'updates',
  });
  const [busy, setBusy] = useState<string | null>(null);
  const enabledSources = (sources.data ?? []).filter((source) => source.enabled && source.descriptor);
  // `local` names the built-in library whatever id an old database gave it; an id that is not an enabled source falls back to the default.
  const selectedSourceId =
    (
      enabledSources.find((source) => source.id === sourceId) ??
      (sourceId === 'local' ? enabledSources.find((source) => source.pluginId === 'reader.local') : undefined) ??
      enabledSources.find((source) => source.isDefault) ??
      enabledSources[0]
    )?.id ?? '';
  const selectedSource = enabledSources.find((source) => source.id === selectedSourceId);
  const sourceFilters = useQuery({
    queryKey: ['source-filters', runtime.api.baseUrl, selectedSourceId],
    queryFn: () => runtime.api.sourceFilters(selectedSourceId),
    enabled: !!selectedSourceId && !!selectedSource?.descriptor?.capabilities.includes('search.filters'),
  });
  const detailQuery = useQuery({
    queryKey: ['source-detail', runtime.api.baseUrl, selectedSourceId, detail?.ref],
    queryFn: () => runtime.api.sourceDetail(selectedSourceId, detail!.ref),
    enabled: !!detail,
  });
  const acquire = useMutation({
    mutationFn: ({ ref, option }: { ref: string; option?: string }) =>
      runtime.api.acquireSource(selectedSourceId, ref, option),
    onError: (reason) =>
      notify(reason instanceof Error ? formatApiError(reason) : t('sources.acquire.failed'), { kind: 'error' }),
  });
  const isLocalLibrary =
    !!selectedSource &&
    (selectedSource.pluginId === 'reader.local' ||
      (selectedSource.descriptor?.builtin === true && selectedSource.sourceType === 'local'));
  const canBrowseLocal = isLocalLibrary && !!selectedSource?.descriptor?.capabilities.includes('browse');
  const browsingLocal = canBrowseLocal && searchState === 'idle' && !searchRequest.current;
  const grouped = searchState !== 'idle' && !isLocalLibrary;
  const results = groupSourceResults(catalogPage?.items ?? [], grouped);
  const filteredResults = results.filter((group) => {
    const q = resultGroupQuery.trim().toLocaleLowerCase();
    return (
      !q ||
      group.entry.title.toLocaleLowerCase().includes(q) ||
      group.entry.authors?.some((author) => author.toLocaleLowerCase().includes(q))
    );
  });
  const shownResults = filteredResults.slice(0, visibleCount);
  const resultTotal = catalogPage?.total;
  const resultCountLabel =
    resultTotal != null
      ? shownResults.length < resultTotal || catalogPage?.nextCursor
        ? ` / ${resultTotal}`
        : ''
      : filteredResults.length > shownResults.length || catalogPage?.nextCursor
        ? ` / ${filteredResults.length}${catalogPage?.nextCursor ? '+' : ''}`
        : '';
  const activeGroup = results.find((group) => group.key === resultGroupKey);
  const canResume =
    !!searchSession.current &&
    !!searchRequest.current &&
    searchState !== 'limited' &&
    !!(catalogPage?.nextCursor || searchState === 'stopped' || searchState === 'error') &&
    keyword.trim() === searchRequest.current.query &&
    JSON.stringify(catalogFilters) === JSON.stringify(searchRequest.current.filters);
  const resume = canResume && (searchState === 'stopped' || searchState === 'error');
  const canRevealMore = visibleCount < filteredResults.length;
  const canFetchMore = browsingLocal
    ? !!catalogPage?.nextCursor
    : !!catalogPage?.nextCursor &&
      canResume &&
      (searchState === 'complete' || searchState === 'stopped' || searchState === 'error');
  const hasMoreResults = canRevealMore || canFetchMore;
  const filterOptions = (field: ExtensionField) => {
    const parent = catalogFilters[field.changeAction ?? field.dependsOn ?? ''];
    return (field.options ?? []).filter(
      (option) => !parent || !option.parentValues || option.parentValues.includes(parent),
    );
  };
  useEffect(() => {
    if (selectedSourceId && sourceId !== selectedSourceId) setSourceId(selectedSourceId);
  }, [selectedSourceId, sourceId]);
  const sourceTypeLabel = (id: string) => types.data?.find((item) => item.id === id)?.label ?? id;
  const stopSearch = () => {
    searchRun.current?.abort();
    searchRun.current = null;
    setCatalogBusy(false);
    setSearchState('stopped');
  };
  const loadLocalCatalog = async (append = false) => {
    if (!selectedSource || !canBrowseLocal || catalogBusy) return;
    if (append && !catalogPage?.nextCursor) return;
    const run = ++catalogEpoch.current;
    setCatalogBusy(true);
    setCatalogError('');
    try {
      const next = await runtime.api.sourceCatalog(selectedSource.id, {
        ...(append && catalogPage?.nextCursor ? { cursor: catalogPage.nextCursor } : {}),
        limit: SEARCH_PAGE_SIZE,
      });
      if (catalogEpoch.current !== run) return;
      if (append && catalogPage) {
        const seen = new Set(catalogPage.items.map((entry) => entry.ref));
        const cursor = next.items.length ? next.nextCursor : undefined;
        const total = next.total ?? catalogPage.total;
        const { nextCursor: _previous, ...rest } = catalogPage;
        setCatalogPage({
          ...rest,
          ...(total != null ? { total } : {}),
          items: [...catalogPage.items, ...next.items.filter((entry) => !seen.has(entry.ref))],
          ...(cursor ? { nextCursor: cursor } : {}),
        });
        setVisibleCount((count) => count + SEARCH_PAGE_SIZE);
      } else {
        setCatalogPage(next);
        setVisibleCount(SEARCH_PAGE_SIZE);
      }
      setSearchState('idle');
    } catch (reason) {
      if (catalogEpoch.current === run) {
        setCatalogError(reason instanceof Error ? formatApiError(reason) : t('sources.search.libraryLoadFailed'));
        setCatalogPage({ items: [] });
      }
    } finally {
      if (catalogEpoch.current === run) setCatalogBusy(false);
    }
  };
  // Clearing the search box returns to the local library listing (or an empty search pane).
  const clearSearch = () => {
    const run = searchRun.current;
    searchRun.current = null;
    run?.abort();
    ++catalogEpoch.current;
    searchSession.current = null;
    searchRequest.current = null;
    setKeyword('');
    setResultGroupKey(null);
    setResultGroupQuery('');
    setAcquired(null);
    setCatalogError('');
    setCatalogPage(undefined);
    setCatalogBusy(false);
    setSearchState('idle');
    setVisibleCount(SEARCH_PAGE_SIZE);
  };
  const searchSources = async (append = false, linked?: string) => {
    const request = append
      ? searchRequest.current
      : { query: linked ?? keyword.trim(), filters: linked ? {} : { ...catalogFilters } };
    if (!request?.query || !selectedSource || catalogBusy || (append && !canResume)) return;
    let run: AbortController | null = null;
    const current = () => searchRun.current === run;
    setCatalogBusy(true);
    setCatalogError('');
    setSearchState('searching');
    try {
      run = new AbortController();
      searchRun.current = run;
      ++catalogEpoch.current;
      if (!append) {
        setCatalogPage(undefined);
        searchSession.current = newId();
        setAcquired(null);
        setResultGroupKey(null);
        setVisibleCount(SEARCH_PAGE_SIZE);
      }
      searchRequest.current = request;
      let merged: SourcePage | undefined = append ? catalogPage : undefined;
      for await (const page of runtime.api.searchSource(
        selectedSource.id,
        {
          ...request,
          sessionId: searchSession.current!,
          ...(append && catalogPage?.nextCursor ? { cursor: catalogPage.nextCursor } : {}),
          limit: SEARCH_PAGE_SIZE,
          resultLimit: 10000,
        },
        { signal: run.signal },
      )) {
        if (!current()) return;
        merged = mergePages(merged, page);
        setCatalogPage(merged);
        if (page.limitReached) {
          setSearchState('limited');
          break;
        }
      }
      if (current()) setSearchState((previous) => (previous === 'limited' ? previous : 'complete'));
    } catch (reason) {
      if (current()) {
        setCatalogError(reason instanceof Error ? formatApiError(reason) : t('sources.search.failedKept'));
        setSearchState('error');
      }
    } finally {
      if (current()) {
        searchRun.current = null;
        setCatalogBusy(false);
      }
    }
  };
  const loadMoreResults = () => {
    if (canRevealMore) {
      setVisibleCount((count) => count + SEARCH_PAGE_SIZE);
      return;
    }
    if (browsingLocal && catalogPage?.nextCursor && !catalogBusy) {
      void loadLocalCatalog(true);
      return;
    }
    if (!canFetchMore || catalogBusy) return;
    void searchSources(true);
  };
  const loadMoreResultsRef = useRef(loadMoreResults);
  loadMoreResultsRef.current = loadMoreResults;
  const bookIdFor = (entry: SourceEntry): string | undefined => {
    if (removedRefs.has(entry.ref)) return undefined;
    return acquiredByRef[entry.ref] ?? entry.metadata?.publicationId;
  };
  const acquireEntry = (entry: SourceEntry, option?: string) =>
    acquire.mutate(option === undefined ? { ref: entry.ref } : { ref: entry.ref, option }, {
      onSuccess: (result) => {
        if (result.kind === 'action-required')
          notify(result.action?.label ?? t('sources.acquire.authorize'), { kind: 'error' });
        else if (result.publicationId) {
          setAcquired({ id: result.publicationId, ref: entry.ref, title: entry.title });
          setAcquiredByRef((previous) => ({ ...previous, [entry.ref]: result.publicationId! }));
          setRemovedRefs((previous) => {
            if (!previous.has(entry.ref)) return previous;
            const next = new Set(previous);
            next.delete(entry.ref);
            return next;
          });
          notify(t('sources.acquire.done', { title: entry.title }), { kind: 'success' });
          void queryClient.invalidateQueries({ queryKey: ['shelf'] });
          void queryClient.invalidateQueries({ queryKey: ['source-acquired'] });
          void queryClient.invalidateQueries({ queryKey: ['source-detail'] });
        }
      },
    });
  const removeEntryFromShelf = async (entry: SourceEntry, bookId: string) => {
    setRemovingBookId(bookId);
    try {
      const result = await runtime.api.browseBatchShelf({ bookIds: [bookId] }, 'remove');
      if (result.applied) {
        setAcquired((previous) => (previous?.ref === entry.ref ? null : previous));
        setAcquiredByRef((previous) => {
          if (!(entry.ref in previous)) return previous;
          const next = { ...previous };
          delete next[entry.ref];
          return next;
        });
        setRemovedRefs((previous) => new Set(previous).add(entry.ref));
      }
      notify(describeShelfAction('remove', result), { kind: result.applied ? 'success' : 'error' });
      void queryClient.invalidateQueries({ queryKey: ['shelf'] });
      void queryClient.invalidateQueries({ queryKey: ['source-acquired'] });
      void queryClient.invalidateQueries({ queryKey: ['source-detail'] });
    } catch (reason) {
      notify(
        reason instanceof Error
          ? formatApiError(reason)
          : t('sources.shelf.removeFailed', { action: SHELF_ACTION_LABELS.remove }),
        {
          kind: 'error',
        },
      );
    } finally {
      setRemovingBookId(null);
    }
  };
  const mutateSubscription = async (id: string, enabled?: boolean) => {
    setBusy(id);
    try {
      if (enabled === undefined) await runtime.api.refreshPublication(id);
      else await runtime.api.configureSubscription(id, { enabled });
      await queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('sources.list.actionFailed'), { kind: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const updateSource = async (id: string, patch: { enabled?: boolean; isDefault?: boolean }) => {
    setBusy(id);
    try {
      await runtime.api.saveSource(id, patch);
      await sources.refetch();
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('sources.editor.saveFailed'), { kind: 'error' });
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    ++catalogEpoch.current;
    searchRun.current?.abort();
    searchRun.current = null;
    setCatalogBusy(false);
    setCatalogPage(undefined);
    setCatalogError('');
    setCatalogFilters({});
    setDetail(null);
    setAcquired(null);
    setAcquiredByRef({});
    setRemovedRefs(new Set());
    searchSession.current = null;
    setSearchState('idle');
    setKeyword('');
    setResultGroupKey(null);
    setResultGroupQuery('');
    setSourceNameQuery('');
    searchRequest.current = null;
    setVisibleCount(SEARCH_PAGE_SIZE);
    setAcquired(null);
    return () => {
      ++catalogEpoch.current;
      searchRun.current?.abort();
      searchRun.current = null;
    };
  }, [selectedSourceId]);
  // Local library is not on 发现 — entering 搜书 loads its first page immediately.
  useEffect(() => {
    if (tab !== 'search' || !canBrowseLocal || !selectedSource || linkedQuery.current) return;
    if (searchState !== 'idle' || keyword.trim() || searchRequest.current) return;
    if (catalogPage || catalogBusy) return;
    void loadLocalCatalog(false);
  }, [tab, selectedSourceId, canBrowseLocal, searchState, keyword, catalogPage, catalogBusy, selectedSource]);
  useEffect(() => {
    if (detail && detailQuery.data) setDetail({ ...detail, ...detailQuery.data });
  }, [detailQuery.data]);
  // Phones keep scrolling the list; a pointer gets an explicit 加载更多.
  useEffect(() => {
    if (!phone || !hasMoreResults) return;
    if (!canRevealMore && (catalogBusy || searchState === 'searching')) return;
    const node = loadMoreSentinel.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreResultsRef.current();
      },
      { root: resultsScroll.current, rootMargin: '240px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    phone,
    hasMoreResults,
    canRevealMore,
    catalogBusy,
    searchState,
    visibleCount,
    filteredResults.length,
    catalogPage?.nextCursor,
  ]);
  // After the reset above: a linked keyword is searched once, on the source it arrived for.
  useEffect(() => {
    const query = linkedQuery.current;
    if (!query || !selectedSource || tab !== 'search') return;
    linkedQuery.current = '';
    setKeyword(query);
    void searchSources(false, query);
  }, [selectedSourceId]);
  // 发现 shows every source that can be browsed or hold acquired books.
  const exploreSources = enabledSources.filter(
    (source) =>
      source.descriptor?.capabilities.includes('browse') ||
      source.descriptor?.capabilities.includes('acquire.file') ||
      source.descriptor?.capabilities.includes('acquire.chapters'),
  );
  const exploreRefresh = useRef<(() => Promise<void>) | null>(null);
  const onExploreRefresh = useCallback(() => exploreRefresh.current?.() ?? Promise.resolve(), []);
  const pull = usePullToRefresh(onExploreRefresh);
  const [exploreLocal, setExploreLocal] = useState(true);
  const onExploreLocal = useCallback((local: boolean) => setExploreLocal(local), []);
  const tabList = [
    ['search', t('sources.tab.search')],
    ...(exploreSources.length || tab === 'explore' ? [['explore', t('sources.tab.explore')]] : []),
    ['sources', t('sources.tab.sources')],
    ['updates', t('sources.tab.updates')],
    ...(admin ? [['plugins', t('sources.tab.plugins')]] : []),
  ] as Array<[SourceTab, string]>;
  const exploring = tab === 'explore';
  return (
    <div ref={exploring ? pull.ref : undefined} className="sources-screen sources-hub">
      <SourcesHeader title={t('sources.hub.title')} backTo={back} />
      <nav className="sources-tabs" role="tablist" aria-label={t('sources.hub.tabsLabel')}>
        {tabList.map(([id, label], index) => (
          <button
            key={id}
            id={`sources-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="sources-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              // Arrow keys move between tabs, one tab stop for the whole row (WAI-ARIA tabs).
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const target =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabList.length - 1
                    : step
                      ? (index + step + tabList.length) % tabList.length
                      : -1;
              if (target < 0) return;
              event.preventDefault();
              const next = tabList[target]![0];
              setTab(next);
              document.getElementById(`sources-tab-${next}`)?.focus();
            }}
          >
            {label}
            {id === 'updates' && (subscriptions.data ?? []).some((item) => item.newChapters > 0) && (
              <span className="sources-tab-dot" aria-label={t('sources.hub.hasUpdates')} />
            )}
          </button>
        ))}
      </nav>
      {exploring && (
        <PullRefreshIndicator
          distance={pull.distance}
          refreshing={pull.refreshing}
          armed={pull.armed}
          {...(exploreLocal
            ? {}
            : {
                idle: t('common.pull.idle'),
                release: t('common.pull.release'),
                busy: t('common.pull.busy'),
              })}
        />
      )}
      <main
        ref={exploring ? pull.scrollRef : undefined}
        className={'sources-body' + (tab === 'search' ? ' sources-body-search' : '')}
        role="tabpanel"
        id="sources-panel"
        aria-labelledby={`sources-tab-${tab}`}
      >
        {tab === 'search' && (
          <>
            <section className="sources-card source-picker">
              {/* The tab already says 搜书; with no source there is nothing to pick, so no disabled picker either. */}
              {enabledSources.length > 0 && (
                <SearchableSelect
                  label={t('sources.pickSource')}
                  value={selectedSourceId}
                  options={enabledSources.map((source) => ({
                    value: source.id,
                    label: source.name + (source.isDefault ? t('sources.defaultSuffix') : ''),
                  }))}
                  onChange={setSourceId}
                />
              )}
              {!selectedSourceId && (
                <p className="muted">
                  {enabledSources.length
                    ? t('sources.search.pickFirst')
                    : sources.isPending
                      ? t('sources.search.readingSources')
                      : t('sources.search.noSources')}
                </p>
              )}
              {/* An empty state names its way out: the fix for "no source" lives on the next tab. */}
              {!selectedSourceId && !enabledSources.length && !sources.isPending && (
                <IconTextButton
                  className="primary source-picker-cta"
                  icon="plus"
                  label={t('sources.search.goManage')}
                  onClick={() => setTab('sources')}
                />
              )}
            </section>
            {selectedSource && (
              <section className="sources-card source-catalog">
                <h2>{t('sources.search.label')}</h2>
                {catalogError && (
                  <Callout tone="error" onDismiss={() => setCatalogError('')}>
                    {catalogError}
                  </Callout>
                )}
                {selectedSource.descriptor?.capabilities.includes('search') && (
                  <form
                    className="sources-search"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void searchSources(resume);
                    }}
                  >
                    {sourceFilters.data
                      ?.filter((field) => field.type === 'select')
                      .map((field) => (
                        <SearchableSelect
                          key={field.key}
                          label={field.label}
                          value={catalogFilters[field.key] ?? ''}
                          disabled={catalogBusy}
                          options={filterOptions(field)}
                          onChange={(value) =>
                            setCatalogFilters((previous) => {
                              const next = { ...previous, [field.key]: value };
                              for (const dependent of sourceFilters.data ?? []) {
                                if (
                                  (dependent.changeAction ?? dependent.dependsOn) === field.key &&
                                  !dependent.options?.some(
                                    (option) =>
                                      option.value === next[dependent.key] &&
                                      (!option.parentValues || !value || option.parentValues.includes(value)),
                                  )
                                )
                                  next[dependent.key] = '';
                              }
                              return next;
                            })
                          }
                        />
                      ))}
                    <label className="source-keyword">
                      <input
                        type="search"
                        aria-label={t('sources.search.label')}
                        placeholder={t('sources.search.placeholder')}
                        required
                        disabled={catalogBusy}
                        value={keyword}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setKeyword(value);
                          if (!value.trim() && searchState !== 'idle') clearSearch();
                        }}
                      />
                    </label>
                    {searchState === 'searching' ? (
                      <button className="button search-stop" type="button" onClick={stopSearch}>
                        {t('sources.search.stop')}
                      </button>
                    ) : (
                      <div className="search-split">
                        <button className="button primary" type="submit" disabled={catalogBusy}>
                          <Icon name="search" size={16} />
                          {resume ? t('sources.search.resume') : t('sources.search.submit')}
                        </button>
                        {searchRequest.current && (
                          <ActionMenu
                            className="button primary search-menu-toggle"
                            label={t('sources.search.options')}
                            items={[
                              {
                                label: t('sources.search.resume'),
                                description: t('sources.search.resumeHint'),
                                disabled: !canResume,
                                onSelect: () => void searchSources(true),
                              },
                              {
                                label: t('sources.search.restart'),
                                description: t('sources.search.restartHint'),
                                onSelect: () => void searchSources(false),
                              },
                            ]}
                          />
                        )}
                      </div>
                    )}
                  </form>
                )}
                {searchState !== 'idle' && (
                  <div className="search-progress" role="status">
                    <span>
                      {t(`sources.search.state.${searchState}`)}
                      {catalogPage?.batch
                        ? ' · ' +
                          t('sources.search.checked', {
                            completed: catalogPage.batch.completed,
                            total: catalogPage.batch.total,
                          })
                        : ''}{' '}
                      {t('sources.search.shown', { shown: shownResults.length, label: resultCountLabel })}
                    </span>
                    {catalogPage?.batch && (
                      <progress
                        aria-label={t('sources.search.progress')}
                        max={Math.max(1, catalogPage.batch.total)}
                        value={catalogPage.batch.completed}
                      />
                    )}
                  </div>
                )}
                {browsingLocal && catalogPage && searchState === 'idle' && (
                  <div className="search-progress" role="status">
                    <span>
                      {t('sources.search.shownLocal', { shown: shownResults.length, label: resultCountLabel })}
                    </span>
                  </div>
                )}
                {catalogPage && grouped && (
                  <label className="catalog-group-filter">
                    {t('sources.search.groupFilter')}
                    <input
                      type="search"
                      placeholder={t('sources.search.groupFilterPlaceholder')}
                      value={resultGroupQuery}
                      onChange={(event) => setResultGroupQuery(event.currentTarget.value)}
                    />
                  </label>
                )}
                {catalogBusy && !catalogPage && <FloatingNotice message={t('sources.search.loadingCatalog')} busy />}
                {catalogPage && !!catalogPage.items.length && (
                  <div ref={resultsScroll} className="source-results">
                    {shownResults.map((group) => (
                      <article className="sources-row catalog-book" key={group.key}>
                        <div className="catalog-book-main">
                          <LazyCover
                            url={sourceCoverUrl(
                              selectedSourceId,
                              group.entries.find((entry) => entry.coverRef || entry.coverUrl) ?? group.entry,
                            )}
                            title={group.entry.title}
                          />
                          <div>
                            <strong>{group.entry.title}</strong>
                            <small>{group.entry.authors?.join(' / ') || t('sources.author.unknown')}</small>
                            {!grouped && group.entry.description && (
                              <p className="source-description">{group.entry.description}</p>
                            )}
                          </div>
                        </div>
                        {grouped ? (
                          <button
                            className="button catalog-source-count"
                            type="button"
                            onClick={() => setResultGroupKey(group.key)}
                          >
                            <span>{t('sources.search.sourceCount', { count: group.entries.length })}</span>
                            <Icon name="chevron-right" size={16} />
                          </button>
                        ) : (
                          <div className="sources-actions">
                            <button className="button" type="button" onClick={() => setDetail(group.entry)}>
                              {t('sources.action.details')}
                            </button>
                            {(() => {
                              const shelfBookId = bookIdFor(group.entry);
                              if (shelfBookId) {
                                return (
                                  <button
                                    className="button primary"
                                    type="button"
                                    onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}
                                  >
                                    {t('sources.action.read')}
                                  </button>
                                );
                              }
                              return (
                                group.entry.options?.length
                                  ? group.entry.options
                                  : [{ id: '', label: t('sources.action.addToShelf') }]
                              ).map((option) => (
                                <button
                                  className="button primary"
                                  type="button"
                                  key={option.id}
                                  disabled={option.available === false || acquire.isPending}
                                  onClick={() => acquireEntry(group.entry, option.id)}
                                >
                                  {option.label}
                                </button>
                              ));
                            })()}
                          </div>
                        )}
                      </article>
                    ))}
                    {hasMoreResults && !phone && (
                      <div className="catalog-pagination">
                        <button
                          className="button"
                          type="button"
                          disabled={!canRevealMore && catalogBusy}
                          onClick={loadMoreResults}
                        >
                          {!canRevealMore && catalogBusy
                            ? t('common.state.loadingPage')
                            : t('sources.explore.loadMore')}
                        </button>
                      </div>
                    )}
                    {hasMoreResults && phone && (
                      <div ref={loadMoreSentinel} className="catalog-load-sentinel" aria-hidden="true">
                        {!canRevealMore && catalogBusy ? (
                          <p className="muted" role="status">
                            {t('common.state.loadingPage')}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
                {catalogPage && !catalogBusy && !catalogPage.items.length && (
                  <div className="catalog-empty">
                    <strong>{browsingLocal ? t('sources.search.emptyLibrary') : t('sources.search.noResults')}</strong>
                    <p>{browsingLocal ? t('sources.search.emptyLibraryHint') : t('sources.search.noResultsHint')}</p>
                  </div>
                )}
                {acquired && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => navigate(`/book/${encodeURIComponent(acquired.id)}`)}
                  >
                    {t('sources.search.readTitle', { title: acquired.title })}
                  </button>
                )}
              </section>
            )}
          </>
        )}
        {tab === 'explore' && (
          <SourceExplore sources={exploreSources} refreshRef={exploreRefresh} onLocal={onExploreLocal} />
        )}
        {tab === 'sources' && (
          <section className="sources-card sources-list">
            <div className="sources-list-heading">
              <h2>
                {t('sources.list.heading')} <span className="source-count">{sources.data?.length ?? 0}</span>
              </h2>
              {admin && (
                <Link className="button source-add" to="/sources/manage/new" state={location.state}>
                  <Icon name="plus" size={16} />
                  {t('sources.list.add')}
                </Link>
              )}
            </div>
            {sources.isPending && <FloatingNotice message={t('sources.loadingSources')} busy />}
            {sources.error && <p className="notice error">{describeError(sources.error)}</p>}
            {!sources.isPending && !sources.data?.length && <p className="muted">{t('sources.list.empty')}</p>}
            {(sources.data ?? []).map((source) => (
              <article className="sources-row source-entry" key={source.id}>
                <div className="source-entry-top">
                  <div className="source-entry-info">
                    <strong>
                      {source.name}
                      {source.isDefault && <span className="source-default-badge">{t('sources.list.default')}</span>}
                    </strong>
                    <small>{source.descriptor?.label ?? sourceTypeLabel(source.sourceType)}</small>
                    <span className={'source-state' + (source.enabled ? ' is-enabled' : '')}>
                      {source.enabled ? t('sources.list.enabled') : t('sources.list.paused')}
                    </span>
                  </div>
                  <div className="source-entry-actions">
                    {source.descriptor?.credentialKeys?.length ? (
                      <Link
                        className="button"
                        to={'/sources/' + encodeURIComponent(source.id) + '/credentials'}
                        state={location.state}
                      >
                        {t('sources.list.login')}
                      </Link>
                    ) : null}
                    {admin && (
                      <ActionMenu
                        label={t('sources.manage')}
                        title={t('sources.manageTitle', { name: source.name })}
                        items={[
                          ...(source.descriptor?.extensions?.pages ?? []).map((page) => ({
                            label: page.title,
                            onSelect: () =>
                              navigate(
                                '/sources/' + encodeURIComponent(source.id) + '/' + encodeURIComponent(page.id),
                                { state: location.state },
                              ),
                          })),
                          {
                            label: t('sources.list.basicSettings'),
                            onSelect: () =>
                              navigate('/sources/manage/' + encodeURIComponent(source.id), { state: location.state }),
                          },
                          {
                            label: source.isDefault ? t('sources.list.unsetDefault') : t('sources.list.setDefault'),
                            disabled:
                              busy === source.id ||
                              (!source.isDefault &&
                                (!source.enabled || !source.descriptor?.capabilities.includes('search'))),
                            onSelect: () => void updateSource(source.id, { isDefault: !source.isDefault }),
                          },
                          {
                            label: source.enabled ? t('sources.list.pause') : t('sources.list.enable'),
                            disabled: busy === source.id,
                            onSelect: () => void updateSource(source.id, { enabled: !source.enabled }),
                          },
                        ]}
                      />
                    )}
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}
        {tab === 'updates' && (
          <section className="sources-card">
            <h2>{t('sources.tab.updates')}</h2>
            <p className="notice">{t('sources.updates.notice')}</p>
            {subscriptions.isPending && <FloatingNotice message={t('sources.updates.loading')} busy />}
            {subscriptions.error && (
              <Callout
                tone="error"
                title={t('sources.updates.failed')}
                action={{ label: t('common.action.retry'), onClick: () => void subscriptions.refetch() }}
              >
                {describeError(subscriptions.error)}
              </Callout>
            )}
            {!subscriptions.isPending && !subscriptions.error && !subscriptions.data?.length && (
              <p>{t('sources.updates.empty')}</p>
            )}
            {(subscriptions.data ?? []).map((item) => (
              <article className="sources-row" key={item.bookId}>
                <div>
                  <strong>{item.title}</strong>
                  <small>
                    {item.newChapters ? t('sources.updates.newChapters', { count: item.newChapters }) : ''}
                    {t('sources.updates.lastSuccess', {
                      time: item.lastSuccessAt ? formatDateTime(item.lastSuccessAt) : t('sources.updates.neverChecked'),
                    })}
                  </small>
                  <small>
                    {item.enabled
                      ? t('sources.updates.nextCheck', { time: formatDateTime(item.nextCheckAt) })
                      : t('sources.updates.off')}
                    {item.lastError ? t('sources.updates.lastError', { error: item.lastError }) : ''}
                  </small>
                </div>
                <div className="sources-actions">
                  <label className="source-interval">
                    {t('sources.updates.interval')}
                    <Select
                      aria-label={t('sources.updates.intervalLabel', { title: item.title })}
                      value={item.intervalMinutes}
                      disabled={busy === item.bookId}
                      onChange={(event) => {
                        const intervalMinutes = Number(event.currentTarget.value);
                        setBusy(item.bookId);
                        void runtime.api
                          .configureSubscription(item.bookId, { intervalMinutes })
                          .then(() => queryClient.invalidateQueries({ queryKey: ['subscriptions'] }))
                          .catch((reason) =>
                            notify(
                              reason instanceof Error ? formatApiError(reason) : t('sources.updates.intervalFailed'),
                              {
                                kind: 'error',
                              },
                            ),
                          )
                          .finally(() => setBusy(null));
                      }}
                    >
                      <option value="15">{t('sources.updates.interval.15m')}</option>
                      <option value="60">{t('sources.updates.interval.1h')}</option>
                      <option value="360">{t('sources.updates.interval.6h')}</option>
                      <option value="1440">{t('sources.updates.interval.1d')}</option>
                    </Select>
                  </label>
                  <button
                    className="button"
                    type="button"
                    disabled={busy === item.bookId}
                    onClick={() => void mutateSubscription(item.bookId, !item.enabled)}
                  >
                    {item.enabled ? t('sources.updates.turnOff') : t('sources.updates.turnOn')}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy === item.bookId}
                    onClick={() => void mutateSubscription(item.bookId)}
                  >
                    {t('sources.updates.checkNow')}
                  </button>
                  <Link className="button" to={'/book/' + encodeURIComponent(item.bookId)}>
                    {t('sources.action.read')}
                  </Link>
                </div>
              </article>
            ))}
          </section>
        )}
        {tab === 'plugins' &&
          (admin ? <PluginManager /> : <Callout tone="warning">{t('sources.plugins.adminOnly')}</Callout>)}
      </main>
      {activeGroup && (
        <Sheet
          title={t('sources.search.groupSheetTitle')}
          subtitle={t('sources.search.sourceCount', { count: activeGroup.entries.length })}
          onClose={() => {
            setResultGroupKey(null);
            setSourceNameQuery('');
          }}
        >
          <div className="sheet-form">
            <p className="sheet-text">{activeGroup.entry.title}</p>
            <input
              className="catalog-source-search"
              type="search"
              aria-label={t('sources.search.findSource')}
              placeholder={t('sources.search.findSource')}
              value={sourceNameQuery}
              onChange={(event) => setSourceNameQuery(event.currentTarget.value)}
            />
            {activeGroup.entries
              .filter((entry) =>
                (entry.sourceName ?? selectedSource?.name ?? '')
                  .toLocaleLowerCase()
                  .includes(sourceNameQuery.trim().toLocaleLowerCase()),
              )
              .map((entry) => {
                const option = entry.options?.[0];
                const shelfBookId = bookIdFor(entry);
                return (
                  <article className="catalog-source-item" key={entry.ref}>
                    <div>
                      <strong>{entry.sourceName ?? selectedSource?.name}</strong>
                      <p className="source-description">
                        {t('sources.search.latestChapter', {
                          chapter: entry.latestChapter || t('sources.search.noInfo'),
                        })}
                      </p>
                    </div>
                    <div className="sources-actions">
                      <Button onClick={() => setDetail(entry)}>{t('sources.action.details')}</Button>
                      {shelfBookId ? (
                        <Button
                          className="primary"
                          onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}
                        >
                          {t('sources.action.read')}
                        </Button>
                      ) : (
                        <Button
                          className="primary"
                          disabled={option?.available === false || acquire.isPending}
                          onClick={() => acquireEntry(entry, option?.id)}
                        >
                          {option?.label ?? t('sources.action.addToShelf')}
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
          </div>
        </Sheet>
      )}
      {detail && (
        <SourceBookDetailSheet
          detail={detail}
          pending={detailQuery.isPending}
          error={detailQuery.error}
          acquiring={acquire.isPending}
          publicationId={bookIdFor(detail)}
          removing={removingBookId !== null && removingBookId === bookIdFor(detail)}
          onAcquire={acquireEntry}
          onRead={(bookId) => navigate(`/book/${encodeURIComponent(bookId)}`)}
          onRemoveFromShelf={(entry, bookId) => void removeEntryFromShelf(entry, bookId)}
          onGoToShelf={() => navigate('/shelf')}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}
