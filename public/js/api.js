// Shared helpers for both pages. Plain browser JS, no build step.
(function () {
  // The UI is served by the same Express app, so same-origin by default.
  // To point it at another deployment, set window.WALLET_API_BASE before this script.
  const BASE = (window.WALLET_API_BASE || '').replace(/\/$/, '');
  const STORAGE_KEY = 'walletId';
  const TIMEOUT_MS = 15000;

  const newKey = () =>
    (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

  async function request(path, { idempotencyKey, ...options } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res;
    try {
      res = await fetch(BASE + path, { ...options, headers, signal: controller.signal });
    } catch (e) {
      // Timeout or network failure: we don't know if the server applied it.
      const err = new Error(
        e.name === 'AbortError'
          ? 'The server took too long to respond. Please try again.'
          : 'Network error. Check your connection and try again.',
      );
      err.retryable = true;
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const isJson = (res.headers.get('content-type') || '').includes('application/json');
    const body = isJson ? await res.json().catch(() => null) : null;
    if (!res.ok) {
      const err = new Error((body && body.error && body.error.message) || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = body && body.error && body.error.code;
      // 429/5xx: the request may be retried safely with the same idempotency key.
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    }
    return { body, headers: res.headers };
  }

  /**
   * Idempotent command helper.
   * The same logical action (same payload) reuses its Idempotency-Key until it
   * gets a definitive answer, so clicking Submit again after a timeout or a
   * 5xx replays the original request instead of moving money twice.
   */
  function idempotentAction(send) {
    let pending = null; // { signature, key }
    return async (payload) => {
      const signature = JSON.stringify(payload);
      if (!pending || pending.signature !== signature) pending = { signature, key: newKey() };
      try {
        const result = await send(payload, pending.key);
        pending = null; // done: the next submit is a new action
        return result;
      } catch (err) {
        if (!err.retryable) pending = null; // definitive failure (4xx): next submit is new
        throw err;
      }
    };
  }

  const api = {
    setup: idempotentAction(({ name, balance }, key) =>
      request('/setup', {
        method: 'POST',
        idempotencyKey: key,
        body: JSON.stringify(balance === undefined ? { name } : { name, balance }),
      }).then((r) => r.body)),
    transact: idempotentAction(({ walletId, amount, description }, key) =>
      request(`/transact/${encodeURIComponent(walletId)}`, {
        method: 'POST',
        idempotencyKey: key,
        body: JSON.stringify({ amount, description }),
      }).then((r) => r.body)),
    wallet: (id) => request(`/wallet/${encodeURIComponent(id)}`).then((r) => r.body),
    transactions: async (walletId, { skip, limit, sortBy, order }) => {
      const qs = new URLSearchParams({ walletId, skip, limit, sortBy, order });
      const { body, headers } = await request(`/transactions?${qs}`);
      return { items: body, total: Number(headers.get('X-Total-Count') || body.length) };
    },
    exportUrl: (walletId, { sortBy, order }) =>
      `${BASE}/transactions/export?${new URLSearchParams({ walletId, sortBy, order })}`,
  };

  const store = {
    get: () => {
      try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
    },
    set: (id) => {
      try { localStorage.setItem(STORAGE_KEY, id); } catch { /* storage unavailable */ }
    },
    clear: () => {
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
    },
  };

  // Amounts have at most 4 decimals; show at least 2 for readability.
  const money = (n) =>
    Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });

  const formatDate = (d) => new Date(d).toLocaleString();

  // Positive decimal with up to 4 fraction digits, e.g. 10, 0.5, 4.1203
  const AMOUNT_RE = /^\d+(\.\d{1,4})?$/;

  window.Wallet = { api, store, money, formatDate, AMOUNT_RE };
})();
