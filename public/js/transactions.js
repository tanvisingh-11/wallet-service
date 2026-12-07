(function () {
  const { api, store, money, formatDate } = window.Wallet;
  const $ = (id) => document.getElementById(id);

  const walletId = store.get();
  // Sorting and paging are done by the API (sortBy/order/skip/limit), so they
  // stay correct across pages instead of only re-ordering the visible rows.
  const state = { page: 0, limit: 10, sortBy: 'date', order: 'desc', total: 0 };
  let requestSeq = 0;

  function el(tag, attrs = {}, text) {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
    if (text !== undefined) node.textContent = text; // textContent: user data never parsed as HTML
    return node;
  }

  function renderRows(items) {
    const tbody = $('rows');
    tbody.replaceChildren();
    if (items.length === 0) {
      const tr = el('tr');
      const td = el('td', { colspan: '5', class: 'empty' }, 'No transactions yet.');
      tr.append(td);
      tbody.append(tr);
      return;
    }
    for (const t of items) {
      const tr = el('tr');
      const kind = t.type === 'DEBIT' ? 'debit' : 'credit';
      const sign = t.amount > 0 ? '+' : t.amount < 0 ? '−' : '';
      tr.append(
        el('td', {}, formatDate(t.date)),
        (() => { const td = el('td'); td.append(el('span', { class: `badge ${t.type}` }, t.type)); return td; })(),
        el('td', { class: 'desc' }, t.description || '—'),
        el('td', { class: `num amount ${kind}` }, `${sign}${money(Math.abs(t.amount))}`),
        el('td', { class: 'num' }, money(t.balance)),
      );
      tbody.append(tr);
    }
  }

  function renderChrome() {
    const pages = Math.max(1, Math.ceil(state.total / state.limit));
    const from = state.total === 0 ? 0 : state.page * state.limit + 1;
    const to = Math.min(state.total, (state.page + 1) * state.limit);
    $('range').textContent = `Showing ${from}–${to} of ${state.total}`;
    $('page-of').textContent = `Page ${state.page + 1} of ${pages}`;
    $('prev').disabled = state.page === 0;
    $('next').disabled = state.page >= pages - 1;

    for (const key of ['date', 'amount']) {
      const th = $(`th-${key}`);
      const active = state.sortBy === key;
      th.setAttribute('aria-sort', active ? (state.order === 'asc' ? 'ascending' : 'descending') : 'none');
      th.querySelector('.arrow').textContent = active ? (state.order === 'asc' ? '↑' : '↓') : '';
    }
    $('export').href = api.exportUrl(walletId, { sortBy: state.sortBy, order: state.order });
  }

  async function load() {
    const seq = ++requestSeq; // ignore out-of-order responses when clicking quickly
    $('msg').textContent = '';
    try {
      const { items, total } = await api.transactions(walletId, {
        skip: state.page * state.limit,
        limit: state.limit,
        sortBy: state.sortBy,
        order: state.order,
      });
      if (seq !== requestSeq) return;
      state.total = total;
      // If the current page is now past the end, step back.
      if (items.length === 0 && total > 0 && state.page > 0) {
        state.page = Math.max(0, Math.ceil(total / state.limit) - 1);
        return load();
      }
      renderRows(items);
      renderChrome();
    } catch (err) {
      if (seq !== requestSeq) return;
      $('msg').textContent = `Could not load transactions: ${err.message}`;
    }
  }

  async function init() {
    if (!walletId) {
      $('no-wallet').hidden = false;
      return;
    }
    try {
      const w = await api.wallet(walletId);
      $('wallet-name').textContent = w.name;
      $('wallet-balance').textContent = money(w.balance);
    } catch (err) {
      if (err.status === 404) {
        store.clear();
        $('no-wallet').hidden = false;
        return;
      }
    }
    $('txn-view').hidden = false;
    renderChrome();
    load();
  }

  document.querySelectorAll('th button[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (state.sortBy === key) {
        state.order = state.order === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortBy = key;
        state.order = 'desc';
      }
      state.page = 0;
      load();
    });
  });

  $('prev').addEventListener('click', () => { if (state.page > 0) { state.page -= 1; load(); } });
  $('next').addEventListener('click', () => { state.page += 1; load(); });
  $('page-size').addEventListener('change', (e) => {
    state.limit = Number(e.target.value);
    state.page = 0;
    load();
  });

  init();
})();
