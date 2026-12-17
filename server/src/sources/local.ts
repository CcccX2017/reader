import type { Db } from '../db/index.ts';
import { type ShelfService, type BookDto } from '../services/shelf.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import type { SourceProvider, CatalogEntry, SourceContext } from './types.ts';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { assertSafeRel, resolveInside } from '../lib/paths.ts';

/** The one resource a local entry has: its cover. */
const COVER_REF = 'cover';

/** A listed book already carries its versioned cover address; reuse its `v`. */
const listed = (book: BookDto & { shelfState?: 'on' | 'off' }): CatalogEntry => entry(book);

function entry(
  book: Pick<BookDto, 'id' | 'title' | 'author' | 'description' | 'format' | 'manualFields'> & {
    coverUrl?: string | null;
    shelfState?: 'on' | 'off';
  },
): CatalogEntry {
  // Versioned like the shelf's `coverUrl` (?v=): the cover response is cached for a day,
  // so a cover changed with 换封面 must arrive under a new address to be seen.
  const version = book.coverUrl ? (/[?&]v=([^&]+)/.exec(book.coverUrl)?.[1] ?? 'cover') : null;
  return {
    ref: book.id,
    title: book.title,
    authors: book.author ? [book.author] : [],
    description: book.description,
    // `coverUrl` is the library cover the search list already knows how to draw.
    // `coverRef` is the same picture fetched through the source, which 发现 uses.
    ...(book.coverUrl ? { coverUrl: book.coverUrl } : {}),
    ...(version ? { coverRef: `${COVER_REF}@${version}` } : {}),
    // A book already on the caller's shelf says which one, so a client offers 阅读 rather than 加入书架.
    options: [{ id: 'read', label: '加入书架', available: true }],
    metadata: {
      format: book.format,
      ...(book.manualFields.length ? { manualFields: book.manualFields } : {}),
      ...(book.shelfState === 'on' ? { publicationId: book.id } : {}),
    },
  };
}

export function createLocalProvider(db: Db, shelf: () => ShelfService, dataDir: string): SourceProvider {
  const detail = async (ctx: SourceContext, ref: string): Promise<CatalogEntry> => {
    const row = db.get<{ id: string }>(
      `SELECT b.id FROM books b
       WHERE b.id = ? AND EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id AND f.missing = 0)`,
      ref,
    );
    if (!row) throw notFound('local book not found', 'ENTRY_NOT_FOUND');
    const onShelf = ctx.userId
      ? db.get<{ n: number }>(
          'SELECT 1 AS n FROM user_books WHERE user_id = ? AND book_id = ? AND hidden = 0',
          ctx.userId,
          ref,
        )
      : undefined;
    return entry({ ...shelf().bookById(ref), shelfState: onShelf ? 'on' : 'off' });
  };
  function page(cursor?: string): number {
    if (cursor && !/^[1-9]\d{0,5}$/.test(cursor)) throw badRequest('invalid catalog cursor');
    return Number(cursor ?? 1);
  }
  return {
    descriptor: { id: 'local', label: '本地书库', version: '1.0.0', capabilities: ['browse', 'search', 'detail'] },
    validateConfig(config) {
      if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).length) {
        throw badRequest('local uses the configured BOOKS_DIR and accepts no instance settings');
      }
    },
    /**
     * One library folder, including the books in folders below it. Subfolders stay
     * in the navigation so 发现 can still step into one, but the list is every novel
     * under this folder: the configured library root is the whole library.
     */
    async browse(ctx, request) {
      const path = request.ref ? assertSafeRel(request.ref) : '';
      const result = shelf().list(ctx.userId, {
        scope: 'library',
        ...(path ? { path } : {}),
        page: page(request.cursor),
        pageSize: request.limit ?? 40,
      });
      const folders = request.cursor ? [] : shelf().folders(path);
      return {
        title: path ? path.split('/').at(-1)! : '本地书库',
        items: result.items.map(listed),
        total: result.total,
        ...(folders.length
          ? {
              navigation: folders.map((name) => ({
                title: name,
                ref: path ? `${path}/${name}` : name,
                kind: 'catalog' as const,
              })),
            }
          : {}),
        ...(result.page * result.pageSize < result.total ? { nextCursor: String(result.page + 1) } : {}),
      };
    },
    /** A local entry's cover, so a browser never needs a second way to load one. */
    async readResource(_ctx, request) {
      const coverPath =
        request.ref === COVER_REF || request.ref.startsWith(`${COVER_REF}@`)
          ? shelf().coverPath(request.publicationRef)
          : null;
      if (!coverPath) throw notFound('local book has no cover', 'RESOURCE_GONE');
      const ext = extname(coverPath).toLowerCase();
      return {
        mediaType:
          ext === '.png'
            ? 'image/png'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.webp'
                ? 'image/webp'
                : ext === '.svg'
                  ? 'image/svg+xml'
                  : 'image/jpeg',
        data: await readFile(resolveInside(dataDir, assertSafeRel(coverPath))),
      };
    },
    async search(ctx, request) {
      const result = shelf().list(ctx.userId, {
        scope: 'library',
        search: request.query,
        page: page(request.cursor),
        pageSize: request.limit ?? 40,
      });
      return {
        items: result.items.map(listed),
        total: result.total,
        ...(result.page * result.pageSize < result.total ? { nextCursor: String(result.page + 1) } : {}),
      };
    },
    detail,
    async acquire(ctx, request) {
      if (request.optionId && request.optionId !== 'read') throw badRequest('unknown acquisition option');
      await detail(ctx, request.entryRef);
      return { kind: 'ready', publicationId: request.entryRef };
    },
  };
}
