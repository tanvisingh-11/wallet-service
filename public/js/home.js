(function () {
  const { api, store, money, formatDate, AMOUNT_RE } = window.Wallet;
  const $ = (id) => document.getElementById(id);

  function show(view) {
    $('loading').hidden = true;
    $('setup-view').hidden = view !== 'setup';
    $('wallet-view').hidden = view !== 'wallet';
  }

  function setMsg(el, text, kind) {
    el.textContent = text || '';
    el.className = `msg${kind ? ` ${kind}` : ''}`;
  }

  function renderWallet(w) {
    $('wallet-name').textContent = w.name;
    $('wallet-balance').textContent = money(w.balance);
    $('wallet-date').textContent = formatDate(w.date);
    $('wallet-id').textContent = w.id;
    show('wallet');
  }

  async function init() {
    const id = store.get();
    if (!id) return show('setup');
    try {
      renderWallet(await api.wallet(id));
    } catch (err) {
      if (err.status === 404) {
        store.clear(); // stale id (e.g. database was reset)
        return show('setup');
      }
      show('setup');
      setMsg($('setup-msg'), `Could not load your wallet: ${err.message}`, 'error');
    }
  }

  // ---- Setup ----
  $('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('setup-msg');
    const name = $('username').value.trim();
    const rawBalance = $('initial-balance').value.trim();

    if (!name) return setMsg(msg, 'Please enter a username.', 'error');
    if (rawBalance && !AMOUNT_RE.test(rawBalance)) {
      return setMsg(msg, 'Initial balance must be a positive number with up to 4 decimals.', 'error');
    }

    $('setup-submit').disabled = true;
    setMsg(msg, 'Creating wallet…');
    try {
      const res = await api.setup({ name, balance: rawBalance ? Number(rawBalance) : undefined });
      store.set(res.id);
      setMsg(msg, '');
      renderWallet(res);
    } catch (err) {
      setMsg(msg, err.message, 'error');
    } finally {
      $('setup-submit').disabled = false;
    }
  });

  // ---- Transact ----
  $('txn-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('txn-msg');
    const raw = $('amount').value.trim();
    const isDebit = document.querySelector('input[name="type"]:checked').value === 'DEBIT';

    if (!AMOUNT_RE.test(raw) || Number(raw) === 0) {
      return setMsg(msg, 'Enter an amount greater than 0 with up to 4 decimals.', 'error');
    }

    const amount = isDebit ? -Number(raw) : Number(raw);
    const description = $('description').value.trim() || (isDebit ? 'Debit' : 'Recharge');

    $('txn-submit').disabled = true;
    setMsg(msg, 'Processing…');
    try {
      const res = await api.transact({ walletId: store.get(), amount, description });
      $('wallet-balance').textContent = money(res.balance);
      $('amount').value = '';
      $('description').value = '';
      setMsg(msg, `${isDebit ? 'Debited' : 'Credited'} ${money(Math.abs(amount))}. Transaction ${res.transactionId}`, 'ok');
    } catch (err) {
      // Retrying the same amount reuses the same Idempotency-Key, so it can't be applied twice.
      setMsg(msg, err.retryable ? `${err.message} Submitting again is safe.` : err.message, 'error');
    } finally {
      $('txn-submit').disabled = false;
    }
  });

  $('forget').addEventListener('click', () => {
    if (!window.confirm('Forget this wallet on this device? The wallet itself is not deleted.')) return;
    store.clear();
    $('setup-form').reset();
    show('setup');
  });

  init();
})();
