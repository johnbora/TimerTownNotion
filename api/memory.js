// Vercel Function: /api/memory — Watch Town's cloud memory (see server/memory.js).

import { createMemoryApi } from '../server/memory.js';
import { blobStorage } from '../server/blobStorage.js';

const api = createMemoryApi({
  storage: blobStorage(),
  // Same-origin calls need no CORS; this lets the old GitHub Pages address
  // upload the ledger it still holds in that browser.
  allowedOrigins: ['https://johnbora.github.io', 'https://watch.xhonibora.com'],
});

export default {
  fetch(request) {
    return api.handle(request);
  },
};
