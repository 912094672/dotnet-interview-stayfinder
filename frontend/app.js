/*
 * app.js — UI logic. Plain JavaScript, no framework, no build step.
 *
 * Core (required):
 *   Query     GET  /api/hotels?q&city&page&pageSize
 *   Query     GET  /api/hotels/{id}/availability?checkIn&checkOut&guests
 *   Mutation  POST /api/reservations                (Idempotency-Key header)
 * Stretch:
 *   Query     GET  /api/reservations?email&status&page&pageSize
 *   Mutation  POST /api/reservations/{id}/cancel     (optimistic concurrency via `version`)
 */
(function () {
  'use strict';

  // ---------- helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const localDate = (offsetDays = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const fmtDate = s => !s ? '' : new Date(s.length === 10 ? `${s}T00:00:00` : s)
    .toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const newKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const LS_EMAIL = 'stayfinder.email';
  const rememberEmail = v => { try { localStorage.setItem(LS_EMAIL, v); } catch { /* ignore */ } };
  const recalledEmail = () => { try { return localStorage.getItem(LS_EMAIL) || ''; } catch { return ''; } };

  const state = {
    hotelPage: 1, hotelPageSize: 6, searchCtrl: null,
    hotel: null, stay: null, avail: null,
    booking: null,
    resPage: 1, resPageSize: 10, resItems: [],
  };

  function toast(msg, kind = '') {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast show ${kind}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.className = 'toast'; }, 3500);
  }

  // Renders an ApiError (ProblemDetails) as an alert box.
  function problemHtml(err) {
    const p = err.problem || {};
    const items = p.errors
      ? Object.entries(p.errors).map(([k, v]) => `<li><b>${esc(k)}</b>: ${esc([].concat(v).join(' '))}</li>`).join('')
      : '';
    return `<div class="alert error"><strong>${esc(p.title || err.message)}</strong>`
      + (err.status ? ` <span class="muted">(HTTP ${err.status})</span>` : '')
      + (p.detail ? `<div>${esc(p.detail)}</div>` : '')
      + (items ? `<ul>${items}</ul>` : '')
      + '</div>';
  }

  function renderPager(el, data, go) {
    const totalPages = Math.max(1, Math.ceil(data.totalCount / data.pageSize));
    el.innerHTML = `
      <button class="secondary" data-go="${data.page - 1}" ${data.page <= 1 ? 'disabled' : ''}>‹ Prev</button>
      <span>Page ${data.page} of ${totalPages} · ${plural(data.totalCount, 'result')}</span>
      <button class="secondary" data-go="${data.page + 1}" ${data.page >= totalPages ? 'disabled' : ''}>Next ›</button>`;
    el.onclick = e => {
      const b = e.target.closest('button[data-go]');
      if (b && !b.disabled) go(Number(b.dataset.go));
    };
  }

  // ---------- settings / connection ----------
  function initSettings() {
    const base = $('#baseUrl');
    const mock = $('#mockMode');
    base.value = Api.settings.baseUrl;
    mock.checked = Api.settings.mock;
    const sync = () => {
      base.disabled = mock.checked;
      $('#resetMock').hidden = !mock.checked;
      setConn();
    };
    base.addEventListener('change', () => { Api.settings.baseUrl = base.value.trim(); setConn(); reloadAll(); });
    mock.addEventListener('change', () => { Api.settings.mock = mock.checked; sync(); reloadAll(); });
    $('#pingBtn').addEventListener('click', ping);
    $('#resetMock').addEventListener('click', () => { MockServer.reset(); toast('Mock data reset', 'ok'); reloadAll(); });
    sync();
  }

  function setConn(text, kind) {
    const el = $('#connStatus');
    el.textContent = text || (Api.settings.mock ? 'Mock mode' : `Live · ${Api.settings.baseUrl}`);
    el.className = `pill ${kind || (Api.settings.mock ? 'warn' : '')}`;
  }

  async function ping() {
    setConn('Checking…');
    try {
      await Api.get('/api/hotels', { query: { page: 1, pageSize: 1 } });
      setConn(Api.settings.mock ? 'Mock OK' : 'Connected', 'ok');
    } catch (e) {
      setConn(`Failed (${e.status || 'network'})`, 'bad');
      toast(e.problem?.detail || e.message, 'bad');
    }
  }

  function reloadAll() {
    loadHotels(1);
    closeHotel();
    if ($('#resForm [name=email]').value.trim()) loadReservations(1);
  }

  // ---------- QUERY: hotel search ----------
  async function loadHotels(page = 1) {
    state.hotelPage = page;
    // Cancel the previous in-flight search so a slow, older response can't overwrite a newer one.
    if (state.searchCtrl) state.searchCtrl.abort();
    const ctrl = new AbortController();
    state.searchCtrl = ctrl;

    const f = Object.fromEntries(new FormData($('#searchForm')));
    const box = $('#hotelResults');
    box.setAttribute('aria-busy', 'true');
    try {
      const data = await Api.get('/api/hotels', {
        query: { q: f.q.trim(), city: f.city.trim(), page, pageSize: state.hotelPageSize },
        signal: ctrl.signal,
      });
      renderHotels(data);
    } catch (e) {
      if (e.name === 'AbortError') return;
      box.innerHTML = problemHtml(e);
      $('#hotelPager').innerHTML = '';
    } finally {
      if (state.searchCtrl === ctrl) box.removeAttribute('aria-busy');
    }
  }

  function renderHotels(data) {
    const box = $('#hotelResults');
    box.innerHTML = !data.items.length
      ? '<p class="empty">No hotels match your filters.</p>'
      : `<div class="grid">${data.items.map(h => `
          <article class="hotel card">
            <div class="hotel-head">
              <h3>${esc(h.name)}</h3>
              <span class="stars" title="${h.starRating} stars">${'★'.repeat(h.starRating)}${'☆'.repeat(5 - h.starRating)}</span>
            </div>
            <div class="muted">${esc(h.city)}</div>
            <div class="price">${h.minPrice != null ? `from <b>${money(h.minPrice)}</b> / night` : '<span class="muted">No rooms listed</span>'}</div>
            <button data-hotel="${esc(h.id)}" data-name="${esc(h.name)}" data-city="${esc(h.city)}" ${h.minPrice == null ? 'disabled' : ''}>See rooms</button>
          </article>`).join('')}</div>`;
    renderPager($('#hotelPager'), data, loadHotels);
  }

  // ---------- QUERY: availability ----------
  function openHotel(hotel) {
    state.hotel = hotel;
    const stay = state.stay || { checkIn: localDate(7), checkOut: localDate(9), guests: 2 };
    const panel = $('#availability');
    panel.hidden = false;
    panel.innerHTML = `
      <div class="panel-head">
        <h2>${esc(hotel.name)} <small class="muted">${esc(hotel.city)}</small></h2>
        <button class="link" id="closeAvail">Close</button>
      </div>
      <form id="availForm" class="filters" novalidate>
        <label>Check-in <input type="date" name="checkIn" value="${esc(stay.checkIn)}"></label>
        <label>Check-out <input type="date" name="checkOut" value="${esc(stay.checkOut)}"></label>
        <label>Guests <input type="number" name="guests" min="1" max="10" value="${esc(stay.guests)}" style="width:80px"></label>
        <button type="submit">Check availability</button>
      </form>
      <div id="roomResults"></div>`;
    $('#closeAvail').onclick = closeHotel;
    $('#availForm').onsubmit = e => { e.preventDefault(); loadAvailability(); };
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    loadAvailability();
  }

  function closeHotel() {
    state.hotel = null;
    state.avail = null;
    $('#availability').hidden = true;
  }

  async function loadAvailability() {
    const hotel = state.hotel;
    if (!hotel) return;
    const f = Object.fromEntries(new FormData($('#availForm')));
    state.stay = { checkIn: f.checkIn, checkOut: f.checkOut, guests: Number(f.guests) };
    const box = $('#roomResults');
    box.innerHTML = '<p class="muted">Loading rooms…</p>';
    try {
      const data = await Api.get(`/api/hotels/${encodeURIComponent(hotel.id)}/availability`, { query: state.stay });
      if (state.hotel !== hotel) return; // user switched hotel while loading
      state.avail = data;
      renderRooms(data);
    } catch (e) {
      if (state.hotel === hotel) box.innerHTML = problemHtml(e);
    }
  }

  function renderRooms(data) {
    const box = $('#roomResults');
    if (!data.rooms.length) { box.innerHTML = '<p class="empty">This hotel has no rooms.</p>'; return; }
    const guests = state.stay.guests;
    box.innerHTML = `
      <p class="muted">${plural(data.nights, 'night')} · ${fmtDate(data.checkIn)} → ${fmtDate(data.checkOut)} · ${plural(guests, 'guest')}</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Room</th><th class="num">Sleeps</th><th class="num">Per night</th><th class="num">Total</th><th class="num">Left</th><th></th></tr></thead>
        <tbody>${data.rooms.map((r, i) => {
          const tooSmall = r.capacity < guests;
          const soldOut = r.available <= 0;
          return `<tr>
            <td>${esc(r.name)}</td>
            <td class="num">${r.capacity}</td>
            <td class="num">${money(r.nightlyRate)}</td>
            <td class="num"><b>${money(r.totalPrice)}</b></td>
            <td class="num">${soldOut ? '<span class="pill bad">Sold out</span>' : r.available}</td>
            <td class="num"><button data-room="${i}" ${tooSmall || soldOut ? 'disabled' : ''} title="${tooSmall ? 'Not enough capacity for your party' : ''}">Book</button></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`;
  }

  // ---------- MUTATION: create reservation ----------
  function openBooking(room) {
    // One idempotency key per booking attempt: retries / double-clicks reuse it, so the
    // server can return the original result instead of creating a duplicate booking.
    state.booking = { room, idempotencyKey: newKey(), done: false };
    const form = $('#bookForm');
    form.reset();
    clearFieldErrors();
    $$('.field', form).forEach(l => { l.hidden = false; });
    $('#bookError').innerHTML = '';
    form.guestEmail.value = recalledEmail();
    const btn = $('#bookSubmit');
    btn.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Book now';
    $('#bookSummary').innerHTML = `
      <div><b>${esc(state.hotel.name)}</b> — ${esc(room.name)}</div>
      <div class="muted">${fmtDate(state.stay.checkIn)} → ${fmtDate(state.stay.checkOut)} · ${plural(state.stay.guests, 'guest')}</div>
      <div class="price"><b>${money(room.totalPrice)}</b> total</div>`;
    $('#bookDialog').showModal();
    form.guestName.focus();
  }

  async function submitBooking(e) {
    e.preventDefault();
    const b = state.booking;
    if (!b || b.done) return;
    const form = $('#bookForm');
    const btn = $('#bookSubmit');
    clearFieldErrors();
    $('#bookError').innerHTML = '';
    btn.disabled = true;
    btn.textContent = 'Booking…';

    const body = {
      hotelId: state.hotel.id,
      roomTypeId: b.room.roomTypeId,
      checkIn: state.stay.checkIn,
      checkOut: state.stay.checkOut,
      guests: state.stay.guests,
      guestName: form.guestName.value.trim(),
      guestEmail: form.guestEmail.value.trim(),
    };

    try {
      const r = await Api.post('/api/reservations', body, { headers: { 'Idempotency-Key': b.idempotencyKey } });
      b.done = true;
      rememberEmail(r.guestEmail);
      $('#resForm [name=email]').value = r.guestEmail;
      $$('.field', form).forEach(l => { l.hidden = true; });
      btn.hidden = true;
      $('#bookSummary').innerHTML = `
        <div class="alert ok"><strong>Booked!</strong> Confirmation <code>${esc(r.confirmationCode)}</code></div>
        <div><b>${esc(r.hotelName)}</b> — ${esc(r.roomTypeName)}</div>
        <div class="muted">${fmtDate(r.checkIn)} → ${fmtDate(r.checkOut)} · ${plural(r.nights, 'night')} · ${plural(r.guests, 'guest')}</div>
        <div class="price"><b>${money(r.totalPrice)}</b> total</div>`;
      loadAvailability();
    } catch (err) {
      if (err.status === 400 && err.problem?.errors) showFieldErrors(err.problem.errors);
      $('#bookError').innerHTML = problemHtml(err);
      if (err.status === 409) loadAvailability(); // sold out: refresh counts behind the dialog
      // A definitive 4xx means the server did not create anything -> next attempt gets a fresh key.
      // Network errors / 5xx keep the same key so a retry is safe.
      if (err.status >= 400 && err.status < 500) b.idempotencyKey = newKey();
      btn.disabled = false;
      btn.textContent = 'Retry';
    }
  }

  function clearFieldErrors() { $$('#bookForm .field-error').forEach(el => { el.textContent = ''; }); }

  // ProblemDetails `errors` keys may come back as "guestEmail", "GuestEmail" or "$.guestEmail".
  function showFieldErrors(errors) {
    for (const [k, v] of Object.entries(errors)) {
      const key = k.replace(/^\$\./, '').toLowerCase();
      const el = $$('#bookForm .field-error').find(x => x.dataset.for.toLowerCase() === key);
      if (el) el.textContent = [].concat(v).join(' ');
    }
  }

  // ---------- QUERY: my reservations ----------
  async function loadReservations(page = 1) {
    state.resPage = page;
    const f = Object.fromEntries(new FormData($('#resForm')));
    const box = $('#resResults');
    box.setAttribute('aria-busy', 'true');
    try {
      const data = await Api.get('/api/reservations', {
        query: { email: f.email.trim(), status: f.status, page, pageSize: state.resPageSize },
      });
      if (f.email.trim()) rememberEmail(f.email.trim());
      renderReservations(data);
    } catch (e) {
      box.innerHTML = problemHtml(e);
      $('#resPager').innerHTML = '';
    } finally {
      box.removeAttribute('aria-busy');
    }
  }

  function renderReservations(data) {
    state.resItems = data.items;
    const box = $('#resResults');
    if (!data.items.length) {
      box.innerHTML = '<p class="empty">No reservations found.</p>';
    } else {
      box.innerHTML = `<div class="card table-wrap"><table>
        <thead><tr><th>Confirmation</th><th>Hotel / room</th><th>Stay</th><th class="num">Guests</th><th class="num">Total</th><th>Status</th><th>Booked</th><th></th></tr></thead>
        <tbody>${data.items.map((r, i) => `<tr>
          <td><code>${esc(r.confirmationCode)}</code></td>
          <td><b>${esc(r.hotelName)}</b><div class="muted">${esc(r.roomTypeName)}</div></td>
          <td>${fmtDate(r.checkIn)} → ${fmtDate(r.checkOut)}<div class="muted">${plural(r.nights, 'night')}</div></td>
          <td class="num">${r.guests}</td>
          <td class="num">${money(r.totalPrice)}</td>
          <td><span class="pill ${r.status === 'Confirmed' ? 'ok' : 'bad'}">${esc(r.status)}</span></td>
          <td class="muted">${fmtDate(r.createdAt)}</td>
          <td>${r.status === 'Confirmed' ? `<button class="secondary" data-cancel="${i}">Cancel</button>` : ''}</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    }
    renderPager($('#resPager'), data, loadReservations);
  }

  // ---------- MUTATION: cancel reservation ----------
  async function cancelReservation(r, btn) {
    if (!confirm(`Cancel reservation ${r.confirmationCode} at ${r.hotelName}?`)) return;
    btn.disabled = true;
    btn.textContent = 'Cancelling…';
    try {
      // `version` is the concurrency token we read; the server rejects the update (409)
      // if the row changed since then.
      await Api.post(`/api/reservations/${encodeURIComponent(r.id)}/cancel`, { version: r.version });
      toast(`Reservation ${r.confirmationCode} cancelled`, 'ok');
    } catch (e) {
      if (e.status === 409) toast('This reservation was changed elsewhere — showing the latest data.', 'warn');
      else toast(e.problem?.detail || e.problem?.title || e.message, 'bad');
    }
    loadReservations(state.resPage);
  }

  // ---------- request log ----------
  function initLog() {
    const list = $('#logList');
    Api.onLog = e => {
      const li = document.createElement('li');
      li.className = e.status === 0 || e.status >= 500 ? 'bad' : e.status >= 400 ? 'warn' : 'ok';
      li.innerHTML = `<span class="m">${esc(e.method)}</span> ${esc(e.url)}<br>`
        + `→ <span class="s">${e.status || esc(e.note)}</span> <span class="muted">${e.ms} ms${e.mock ? ' · mock' : ''}</span>`;
      list.prepend(li);
      while (list.children.length > 60) list.lastChild.remove();
    };
    $('#clearLog').addEventListener('click', () => { list.innerHTML = ''; });
  }

  // ---------- wiring ----------
  function init() {
    initLog();
    initSettings();

    $$('.tab').forEach(tab => tab.addEventListener('click', () => {
      $$('.tab').forEach(t => t.classList.toggle('active', t === tab));
      $$('.tab-panel').forEach(p => { p.hidden = p.id !== `tab-${tab.dataset.tab}`; });
    }));

    const search = $('#searchForm');
    search.addEventListener('submit', e => { e.preventDefault(); loadHotels(1); });
    const searchSoon = debounce(() => loadHotels(1), 300);
    search.q.addEventListener('input', searchSoon);
    search.city.addEventListener('input', searchSoon);

    $('#hotelResults').addEventListener('click', e => {
      const b = e.target.closest('button[data-hotel]');
      if (b) openHotel({ id: Number(b.dataset.hotel), name: b.dataset.name, city: b.dataset.city });
    });
    $('#availability').addEventListener('click', e => {
      const b = e.target.closest('button[data-room]');
      if (b && state.avail) openBooking(state.avail.rooms[Number(b.dataset.room)]);
    });

    $('#bookForm').addEventListener('submit', submitBooking);
    $('#bookClose').addEventListener('click', () => $('#bookDialog').close());

    const resForm = $('#resForm');
    resForm.email.value = recalledEmail();
    resForm.addEventListener('submit', e => { e.preventDefault(); loadReservations(1); });
    resForm.status.addEventListener('change', () => { if (resForm.email.value.trim()) loadReservations(1); });
    $('#resResults').addEventListener('click', e => {
      const b = e.target.closest('button[data-cancel]');
      if (b) cancelReservation(state.resItems[Number(b.dataset.cancel)], b);
    });

    loadHotels(1);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
