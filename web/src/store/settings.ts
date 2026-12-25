import type { KeyValueStore } from '../core/platform.ts';
import type { ViewSettings } from '../ui/reader-view.ts';
import { validReaderPaper, type ReaderPaper } from '../shared/theme/theme.ts';
import { t, type MessageKey } from '../shared/i18n/index.ts';
import { normalizeTapZones, tapZonePreset, type TapZoneGrid } from '../ui/tap-zones.ts';
import { notePreferenceWrite } from './preference-writes.ts';

/**
 * Reader preferences.
 *
 * Kept on this device unless 偏好设置 (or the reader's own 设置 / 外观) switches
 * 保存位置 to the account. The switch itself stays on the device: a phone can
 * keep its own text size while a tablet follows the account.
 */

const KEY = 'reader.settings.v1';
const SERVER_KEY = 'reader.server.v1';

/** How densely the shelf lays its covers out. */
export type ShelfDensity = 'compact' | 'cozy' | 'comfortable';
/**
 * What the shelf can be ordered by.
 *
 * Four keys, and they answer three different questions a reader actually asks:
 * *where was I* (`recent`, the default), *what did I just put in there* (`added`),
 * and *what is this book called / who wrote it* (`title`, `author`).
 *
 * `recent` is the one the shelf opens on, and it is deliberately not the same
 * question as `added`: a library that opens on "what did I add last" answers a
 * question the reader asks once a week, while "where was I" is asked every time
 * the app is opened. `updated` is kept as an alias of `added` so a stored
 * preference from an older build keeps working (see `shelf-settings.tsx`).
 */
export type ShelfSort = 'recent' | 'added' | 'title' | 'author';
/**
 * How many covers 首页「我的书架」 draws.
 *
 * The numbers all fit in one shelf page. `all` is the whole shelf, fetched
 * across pages rather than cut off at the first one.
 */
export const HOME_SHELF_COUNTS = [4, 8, 12, 16] as const;
export type HomeShelfCount = (typeof HOME_SHELF_COUNTS)[number] | 'all';

export type ReadoutMode = 'none' | 'book' | 'chapter' | 'progress' | 'time';
/**
 * Labels are getters, read when a screen renders, so they follow the interface
 * language without the reader chrome knowing about it.
 */
export const READOUT_FIELDS = [
  {
    key: 'readoutTopLeft',
    get label() {
      return t('common.readout.topLeft');
    },
  },
  {
    key: 'readoutTopRight',
    get label() {
      return t('common.readout.topRight');
    },
  },
  {
    key: 'readoutBottomLeft',
    get label() {
      return t('common.readout.bottomLeft');
    },
  },
  {
    key: 'readoutBottomRight',
    get label() {
      return t('common.readout.bottomRight');
    },
  },
] as const;
const READOUT_LABELS: Record<ReadoutMode, Extract<MessageKey, `common.readout.${ReadoutMode}`>> = {
  none: 'common.readout.none',
  book: 'common.readout.book',
  chapter: 'common.readout.chapter',
  progress: 'common.readout.progress',
  time: 'common.readout.time',
};
export const READOUT_OPTIONS: Array<{ value: ReadoutMode; readonly label: string }> = (
  Object.keys(READOUT_LABELS) as ReadoutMode[]
).map((value) => ({
  value,
  get label() {
    return t(READOUT_LABELS[value]);
  },
}));

export interface AppSettings extends ViewSettings {
  readoutTopLeft: ReadoutMode;
  readoutTopRight: ReadoutMode;
  readoutBottomLeft: ReadoutMode;
  readoutBottomRight: ReadoutMode;
  /**
   * 点击区域: one action per cell of a 3×3 grid, row-major (see `ui/tap-zones.ts`).
   * Supersedes `tapZone`, which is kept so an older build on the same device still
   * finds the setting it knows; a device without a grid derives it from `tapZone`.
   */
  tapZones: TapZoneGrid;
  /** UTF-8 by default; a reader can force another for an odd TXT file. */
  txtEncoding: string;
  bilingualCss: string;
  /** Only meaningful for fixed-layout books. */
  comicDirection: 'ltr' | 'rtl';
  /**
   * The page's own colours (阅读纸色): 白纸, 暖黄, 浅绿, 灰调, 夜间, or `theme` for the
   * reading theme's. Per device, like the font size; the chrome keeps its theme.
   */
  paper: ReaderPaper;
  /** A light paper gives way to the theme's dark values while the app is dark. */
  paperFollowsDark: boolean;
  /** Read-aloud preferences. The voice itself is per device, like the rest. */
  ttsRate: number;
  ttsPitch: number;
  ttsVolume: number;
  ttsVoice: string;
  /** Keep reading into the next chapter when the current one runs out. */
  ttsAutoAdvance: boolean;
  /**
   * Which engine speaks.
   *
   * `auto` rather than a concrete engine, because the right answer depends on the
   * host and the reader has no way to know: the native engine does not exist in a
   * browser, the HTTP engine does not exist on a server with no `TTS_URL`, and a
   * phone that had one engine yesterday may have another today. `auto` resolves
   * per session against what is actually there (see `speechAvailability`), and
   * pinning a specific engine is offered for the reader who wants it — usually to
   * escape a bad voice on the system engine.
   */
  ttsEngine: 'auto' | 'system' | 'http' | 'native';

  // ---- shelf ----
  /**
   * Covers per row, i.e. how much of the title is readable.
   *
   * A per-device setting for the same reason the font size is: a phone with a
   * 6-inch screen and a desktop monitor want different numbers of covers, and a
   * synced value would be wrong on one of them.
   */
  shelfDensity: ShelfDensity;
  /** How 发现 draws books: a list with descriptions, or a grid of covers. */
  exploreLayout: 'list' | 'grid';
  /** What the shelf sorts by when the reader has not picked this session. */
  shelfSort: ShelfSort;
  /** How many books 首页「我的书架」 shows. The shelf page itself stays paginated. */
  homeShelfCount: HomeShelfCount;
  /** Order of that home row. Independent of `shelfSort`, which the shelf page overwrites as its chips change. */
  homeShelfSort: ShelfSort;
  /** Show the author under each cover. Off makes the grid much quieter. */
  shelfShowAuthor: boolean;
  /** Show the progress bar under a cover that has been started. */
  shelfShowProgress: boolean;
  /**
   * Keep the screen on while a book is open.
   *
   * Off unless the reader asks: a phone left on a page should still lock.
   * It applies only inside the reader; the shelf and the library keep the
   * system's own timeout.
   */
  keepAwake: boolean;
  /**
   * Open the last-read novel when the app itself opens on the home page.
   *
   * Off unless the reader asks. A link that already names a page is left alone,
   * and coming back to the home page later in the same visit does not jump again.
   */
  resumeReading: boolean;
  /**
   * How long one 仿真 turn takes, in milliseconds.
   *
   * The settings slider speaks in tenths of a second, from 0.1s to 1.2s.
   * 400 is the speed the curl was drawn at before the slider existed.
   */
  flipDuration: number;
  /**
   * Phone bottom bar. Wide screens stay a sidebar either way.
   */
  navStyle: 'glass' | 'solid';
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  readoutTopLeft: 'chapter',
  readoutTopRight: 'none',
  readoutBottomLeft: 'progress',
  readoutBottomRight: 'time',
  mode: 'scroll',
  fontScale: 1,
  lineHeight: 'inherit',
  theme: 'light',
  fit: 'contain',
  direction: 'ltr',
  fontFamily: 'inherit',
  pageMargin: 1.5,
  textAlign: 'inherit',
  brightness: 1,
  pageAnimation: 'slide',
  /** 仿真翻页的时长，毫秒。滑块是 0.1 秒到 1.2 秒，默认 0.4 秒。 */
  flipDuration: 400,
  tapZone: 'standard',
  tapZones: tapZonePreset('standard'),
  txtIndent: 2,
  txtParagraphGap: 0.55,
  txtEncoding: '',
  bilingualCss: '',
  comicDirection: 'ltr',
  focus: false,
  paper: 'theme',
  paperFollowsDark: true,
  ttsRate: 1,
  ttsPitch: 1,
  ttsVolume: 1,
  ttsVoice: '',
  ttsAutoAdvance: true,
  ttsEngine: 'auto',
  shelfDensity: 'cozy',
  exploreLayout: 'list',
  shelfSort: 'recent',
  homeShelfCount: 8,
  homeShelfSort: 'recent',
  shelfShowAuthor: true,
  shelfShowProgress: true,
  keepAwake: false,
  resumeReading: false,
  navStyle: 'solid',
};

/** 仿真翻页时长：0.1 秒到 1.2 秒，步进 0.1 秒，缺省 0.4 秒。 */
export function flipDurationMs(value: unknown): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(n)) return 400;
  const step = Math.round(n / 100) * 100;
  return Math.min(1200, Math.max(100, step));
}

/** Fills gaps and folds old stored values forward. A bad value becomes the default. */
export function normalizeAppSettings(value: unknown): AppSettings {
  const parsed = (value && typeof value === 'object' ? value : {}) as Partial<AppSettings> & { shelfSort?: string };
  const settings: AppSettings = { ...DEFAULT_APP_SETTINGS, ...parsed };
  if (typeof settings.bilingualCss !== 'string') settings.bilingualCss = '';
  for (const { key } of READOUT_FIELDS) {
    if (!READOUT_OPTIONS.some((option) => option.value === settings[key])) settings[key] = DEFAULT_APP_SETTINGS[key];
  }
  /*
   * `updated` used to be the shelf's only date sort and it meant "the file
   * changed" — which for a library imported once is very nearly "when I added
   * it". It is now *named* `added`. `title` and `author` still mean what they meant.
   */
  if (settings.shelfSort === ('updated' as string)) settings.shelfSort = 'added';
  /*
   * The reading paper is the reader's old page theme coming back as its own
   * setting: a device that had chosen sepia, green or dark before V3 gets the
   * matching paper the first time, instead of silently losing it.
   */
  if (parsed.paper === undefined) {
    const legacy: Record<string, ReaderPaper> = { sepia: 'warm', green: 'green', dark: 'night' };
    settings.paper = legacy[String(parsed.theme)] ?? 'theme';
  }
  settings.paper = validReaderPaper(settings.paper);
  settings.tapZones = normalizeTapZones(parsed.tapZones, parsed.tapZone);
  if (typeof settings.paperFollowsDark !== 'boolean') settings.paperFollowsDark = true;
  if (typeof settings.keepAwake !== 'boolean') settings.keepAwake = false;
  if (typeof settings.resumeReading !== 'boolean') settings.resumeReading = false;
  if (typeof settings.focus !== 'boolean') settings.focus = false;
  if (!['none', 'slide', 'fade', 'flip'].includes(settings.pageAnimation))
    settings.pageAnimation = DEFAULT_APP_SETTINGS.pageAnimation;
  settings.flipDuration = flipDurationMs(settings.flipDuration);
  if (!['list', 'grid'].includes(settings.exploreLayout)) settings.exploreLayout = DEFAULT_APP_SETTINGS.exploreLayout;
  if (!['recent', 'added', 'title', 'author'].includes(settings.shelfSort))
    settings.shelfSort = DEFAULT_APP_SETTINGS.shelfSort;
  if (
    settings.homeShelfCount !== 'all' &&
    !(HOME_SHELF_COUNTS as readonly number[]).includes(settings.homeShelfCount)
  ) {
    settings.homeShelfCount = DEFAULT_APP_SETTINGS.homeShelfCount;
  }
  if (!['recent', 'added', 'title', 'author'].includes(settings.homeShelfSort))
    settings.homeShelfSort = DEFAULT_APP_SETTINGS.homeShelfSort;
  if (settings.navStyle !== 'glass' && settings.navStyle !== 'solid') settings.navStyle = 'solid';
  return settings;
}

export class SettingsStore {
  private settings: AppSettings = { ...DEFAULT_APP_SETTINGS };
  private loaded = false;

  constructor(private readonly kv: KeyValueStore) {}

  async load(): Promise<AppSettings> {
    if (this.loaded) return this.settings;
    const raw = await this.kv.get(KEY);
    if (raw) {
      try {
        this.settings = normalizeAppSettings(JSON.parse(raw));
      } catch {
        this.settings = { ...DEFAULT_APP_SETTINGS };
      }
    }
    this.loaded = true;
    return this.settings;
  }

  get current(): AppSettings {
    return this.settings;
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    this.settings = { ...this.settings, ...patch };
    await this.kv.set(KEY, JSON.stringify(this.settings));
    notePreferenceWrite();
    return this.settings;
  }

  /** Replaces the whole document, for a copy that arrived from the account. */
  async adopt(value: unknown): Promise<AppSettings> {
    this.settings = normalizeAppSettings(value);
    await this.kv.set(KEY, JSON.stringify(this.settings));
    this.loaded = true;
    return this.settings;
  }

  async serverUrl(): Promise<string> {
    // An Android build ships with a baked-in default and an empty stored value
    // must not shadow it, so the fallback lives in the caller.
    return (await this.kv.get(SERVER_KEY)) ?? '';
  }

  async setServerUrl(url: string): Promise<void> {
    await this.kv.set(SERVER_KEY, url.replace(/\/+$/, ''));
  }
}
