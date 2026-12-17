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
    onError: (reason) => notify(reason instanceof Error ? reason.message : '加入书架失败', { kind: 'error' }),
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
        setCatalogError(reason instanceof Error ? reason.message : '加载书库失败，请重试');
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
        setCatalogError(reason instanceof Error ? reason.message : '搜索失败，已保留找到的书籍。');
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
        if (result.kind === 'action-required') notify(result.action?.label ?? '请先完成授权', { kind: 'error' });
        else if (result.publicationId) {
          setAcquired({ id: result.publicationId, ref: entry.ref, title: entry.title });
          setAcquiredByRef((previous) => ({ ...previous, [entry.ref]: result.publicationId! }));
          setRemovedRefs((previous) => {
            if (!previous.has(entry.ref)) return previous;
            const next = new Set(previous);
            next.delete(entry.ref);
            return next;
          });
          notify(`已加入书架：《${entry.title}》`, { kind: 'success' });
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
      notify(reason instanceof Error ? reason.message : `${SHELF_ACTION_LABELS.remove}失败，请稍后重试。`, {
        kind: 'error',
      });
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
      notify(reason instanceof Error ? reason.message : '操作失败，请重试', { kind: 'error' });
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
      notify(reason instanceof Error ? reason.message : '保存书源失败，请重试', { kind: 'error' });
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
    ['search', '搜书'],
    ...(exploreSources.length || tab === 'explore' ? [['explore', '发现']] : []),
    ['sources', '书源管理'],
    ['updates', '自动追更'],
    ...(admin ? [['plugins', '插件管理']] : []),
  ] as Array<[SourceTab, string]>;
  const exploring = tab === 'explore';
  return (
    <div ref={exploring ? pull.ref : undefined} className="sources-screen sources-hub">
      <SourcesHeader title="书源与追更" backTo={back} />
      <nav className="sources-tabs" role="tablist" aria-label="书源功能">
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
              <span className="sources-tab-dot" aria-label="有更新" />
            )}
          </button>
        ))}
      </nav>
      {exploring && (
        <PullRefreshIndicator
          distance={pull.distance}
          refreshing={pull.refreshing}
          armed={pull.armed}
          {...(exploreLocal ? {} : { idle: '下拉刷新', release: '松开刷新', busy: '正在刷新…' })}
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
                  label="选择来源"
                  value={selectedSourceId}
                  options={enabledSources.map((source) => ({
                    value: source.id,
                    label: source.name + (source.isDefault ? '（默认）' : ''),
                  }))}
                  onChange={setSourceId}
                />
              )}
              {!selectedSourceId && (
                <p className="muted">
                  {enabledSources.length
                    ? '选择来源后，即可搜索书籍。'
                    : sources.isPending
                      ? '正在读取来源…'
                      : '还没有可用的书源。添加或启用一个书源后，就能在这里搜书。'}
                </p>
              )}
              {/* An empty state names its way out: the fix for "no source" lives on the next tab. */}
              {!selectedSourceId && !enabledSources.length && !sources.isPending && (
                <IconTextButton
                  className="primary source-picker-cta"
                  icon="plus"
                  label="前往书源管理"
                  onClick={() => setTab('sources')}
                />
              )}
            </section>
            {selectedSource && (
              <section className="sources-card source-catalog">
                <h2>搜索书籍</h2>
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
                        aria-label="搜索书籍"
                        placeholder="输入书名或作者"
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
                        停止搜索
                      </button>
                    ) : (
                      <div className="search-split">
                        <button className="button primary" type="submit" disabled={catalogBusy}>
                          <Icon name="search" size={16} />
                          {resume ? '继续搜索' : '搜索'}
                        </button>
                        {searchRequest.current && (
                          <ActionMenu
                            className="button primary search-menu-toggle"
                            label="搜索选项"
                            items={[
                              {
                                label: '继续搜索',
                                description: '保留结果，继续未完成的来源',
                                disabled: !canResume,
                                onSelect: () => void searchSources(true),
                              },
                              {
                                label: '重新搜索',
                                description: '清空结果，从头搜索',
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
                      {
                        {
                          searching: '正在搜索',
                          stopped: '已停止搜索',
                          complete: '搜索完成',
                          error: '搜索中断',
                          limited: '已达到结果上限',
                        }[searchState]
                      }
                      {catalogPage?.batch
                        ? ` · 已检查 ${catalogPage.batch.completed} / ${catalogPage.batch.total} 个来源`
                        : ''}{' '}
                      · 已显示 {shownResults.length}
                      {resultCountLabel} 本书
                    </span>
                    {catalogPage?.batch && (
                      <progress
                        aria-label="书源搜索进度"
                        max={Math.max(1, catalogPage.batch.total)}
                        value={catalogPage.batch.completed}
                      />
                    )}
                  </div>
                )}
                {browsingLocal && catalogPage && searchState === 'idle' && (
                  <div className="search-progress" role="status">
                    <span>
                      已显示 {shownResults.length}
                      {resultCountLabel} 本
                    </span>
                  </div>
                )}
                {catalogPage && grouped && (
                  <label className="catalog-group-filter">
                    筛选分组
                    <input
                      type="search"
                      placeholder="搜索书名或作者"
                      value={resultGroupQuery}
                      onChange={(event) => setResultGroupQuery(event.currentTarget.value)}
                    />
                  </label>
                )}
                {catalogBusy && !catalogPage && <FloatingNotice message="正在加载目录…" busy />}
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
                            <small>{group.entry.authors?.join(' / ') || '作者未知'}</small>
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
                            <span>{group.entries.length} 条书源</span>
                            <Icon name="chevron-right" size={16} />
                          </button>
                        ) : (
                          <div className="sources-actions">
                            <button className="button" type="button" onClick={() => setDetail(group.entry)}>
                              详情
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
                                    阅读
                                  </button>
                                );
                              }
                              return (
                                group.entry.options?.length ? group.entry.options : [{ id: '', label: '加入书架' }]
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
                          {!canRevealMore && catalogBusy ? '正在加载…' : '加载更多'}
                        </button>
                      </div>
                    )}
                    {hasMoreResults && phone && (
                      <div ref={loadMoreSentinel} className="catalog-load-sentinel" aria-hidden="true">
                        {!canRevealMore && catalogBusy ? (
                          <p className="muted" role="status">
                            正在加载…
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}
                {catalogPage && !catalogBusy && !catalogPage.items.length && (
                  <div className="catalog-empty">
                    <strong>{browsingLocal ? '书库里还没有书' : '没有找到匹配书籍'}</strong>
                    <p>
                      {browsingLocal
                        ? '把书籍放进书库目录并扫描后，就会出现在这里。'
                        : '试试其他关键词，或调整搜索范围。'}
                    </p>
                  </div>
                )}
                {acquired && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => navigate(`/book/${encodeURIComponent(acquired.id)}`)}
                  >
                    阅读《{acquired.title}》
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
                我的来源 <span className="source-count">{sources.data?.length ?? 0}</span>
              </h2>
              {admin && (
                <Link className="button source-add" to="/sources/manage/new" state={location.state}>
                  <Icon name="plus" size={16} />
                  添加来源
                </Link>
              )}
            </div>
            {sources.isPending && <FloatingNotice message="正在加载书源…" busy />}
            {sources.error && <p className="notice error">{describeError(sources.error)}</p>}
            {!sources.isPending && !sources.data?.length && (
              <p className="muted">还没有配置书源。请添加来源或启用插件。</p>
            )}
            {(sources.data ?? []).map((source) => (
              <article className="sources-row source-entry" key={source.id}>
                <div className="source-entry-top">
                  <div className="source-entry-info">
                    <strong>
                      {source.name}
                      {source.isDefault && <span className="source-default-badge">默认</span>}
                    </strong>
                    <small>{source.descriptor?.label ?? sourceTypeLabel(source.sourceType)}</small>
                    <span className={'source-state' + (source.enabled ? ' is-enabled' : '')}>
                      {source.enabled ? '已启用' : '已暂停'}
                    </span>
                  </div>
                  <div className="source-entry-actions">
                    {source.descriptor?.credentialKeys?.length ? (
                      <Link
                        className="button"
                        to={'/sources/' + encodeURIComponent(source.id) + '/credentials'}
                        state={location.state}
                      >
                        书源登录
                      </Link>
                    ) : null}
                    {admin && (
                      <ActionMenu
                        label="管理"
                        title={`${source.name}管理`}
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
                            label: '基本设置',
                            onSelect: () =>
                              navigate('/sources/manage/' + encodeURIComponent(source.id), { state: location.state }),
                          },
                          {
                            label: source.isDefault ? '取消默认' : '设为默认',
                            disabled:
                              busy === source.id ||
                              (!source.isDefault &&
                                (!source.enabled || !source.descriptor?.capabilities.includes('search'))),
                            onSelect: () => void updateSource(source.id, { isDefault: !source.isDefault }),
                          },
                          {
                            label: source.enabled ? '暂停' : '启用',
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
            <h2>自动追更</h2>
            <p className="notice">服务端定时检查目录，浏览器关闭后继续运行。正文和图片在阅读时缓存。</p>
            {subscriptions.isPending && <FloatingNotice message="正在加载追更列表…" busy />}
            {subscriptions.error && (
              <Callout
                tone="error"
                title="追更列表加载失败"
                action={{ label: '重试', onClick: () => void subscriptions.refetch() }}
              >
                {describeError(subscriptions.error)}
              </Callout>
            )}
            {!subscriptions.isPending && !subscriptions.error && !subscriptions.data?.length && (
              <p>先从章节书源加入书籍，再开启追更。</p>
            )}
            {(subscriptions.data ?? []).map((item) => (
              <article className="sources-row" key={item.bookId}>
                <div>
                  <strong>{item.title}</strong>
                  <small>
                    {item.newChapters ? '新增 ' + item.newChapters + ' 章 · ' : ''}上次成功：
                    {item.lastSuccessAt ? new Date(item.lastSuccessAt).toLocaleString() : '尚未检查'}
                  </small>
                  <small>
                    {item.enabled ? '下次检查：' + new Date(item.nextCheckAt).toLocaleString() : '自动追更已关闭'}
                    {item.lastError ? ' · 检查失败：' + item.lastError : ''}
                  </small>
                </div>
                <div className="sources-actions">
                  <label className="source-interval">
                    检查间隔
                    <Select
                      aria-label={`${item.title}检查间隔`}
                      value={item.intervalMinutes}
                      disabled={busy === item.bookId}
                      onChange={(event) => {
                        const intervalMinutes = Number(event.currentTarget.value);
                        setBusy(item.bookId);
                        void runtime.api
                          .configureSubscription(item.bookId, { intervalMinutes })
                          .then(() => queryClient.invalidateQueries({ queryKey: ['subscriptions'] }))
                          .catch((reason) =>
                            notify(reason instanceof Error ? reason.message : '修改检查间隔失败，请重试', {
                              kind: 'error',
                            }),
                          )
                          .finally(() => setBusy(null));
                      }}
                    >
                      <option value="15">15 分钟</option>
                      <option value="60">1 小时</option>
                      <option value="360">6 小时</option>
                      <option value="1440">1 天</option>
                    </Select>
                  </label>
                  <button
                    className="button"
                    type="button"
                    disabled={busy === item.bookId}
                    onClick={() => void mutateSubscription(item.bookId, !item.enabled)}
                  >
                    {item.enabled ? '关闭追更' : '开启追更'}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={busy === item.bookId}
                    onClick={() => void mutateSubscription(item.bookId)}
                  >
                    立即检查
                  </button>
                  <Link className="button" to={'/book/' + encodeURIComponent(item.bookId)}>
                    阅读
                  </Link>
                </div>
              </article>
            ))}
          </section>
        )}
        {tab === 'plugins' && (admin ? <PluginManager /> : <Callout tone="warning">只有管理员可以管理插件</Callout>)}
      </main>
      {activeGroup && (
        <Sheet
          title="书源列表"
          subtitle={`${activeGroup.entries.length} 条书源`}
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
              aria-label="搜索书源"
              placeholder="搜索书源"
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
                      <p className="source-description">最新章节：{entry.latestChapter || '暂无信息'}</p>
                    </div>
                    <div className="sources-actions">
                      <Button onClick={() => setDetail(entry)}>详情</Button>
                      {shelfBookId ? (
                        <Button
                          className="primary"
                          onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}
                        >
                          阅读
                        </Button>
                      ) : (
                        <Button
                          className="primary"
                          disabled={option?.available === false || acquire.isPending}
                          onClick={() => acquireEntry(entry, option?.id)}
                        >
                          {option?.label ?? '加入书架'}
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
