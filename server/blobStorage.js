// Vercel Blob (private store) behind the small storage interface memory.js uses.

import { put, get, list, BlobPreconditionFailedError } from '@vercel/blob';
import { ConflictError } from './memory.js';

export function blobStorage() {
  return {
    // Connecting a Blob store to the Vercel project sets this token.
    configured: !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID),

    async read(path) {
      // Straight from storage: another device must never see a stale copy.
      const res = await get(path, { access: 'private', useCache: false });
      if (!res || res.statusCode !== 200) return null;
      return { text: await new Response(res.stream).text(), etag: res.blob.etag };
    },

    async write(path, text, { ifMatch, createOnly = false } = {}) {
      try {
        await put(path, text, {
          access: 'private',
          addRandomSuffix: false,
          contentType: 'application/json',
          cacheControlMaxAge: 60,
          ...(ifMatch ? { ifMatch } : { allowOverwrite: !createOnly }),
        });
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError || /already exists/i.test(e?.message || '')) {
          throw new ConflictError(e.message);
        }
        throw e;
      }
    },

    async list(prefix) {
      const out = [];
      let cursor;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        out.push(...page.blobs.map((b) => b.pathname));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return out;
    },
  };
}
