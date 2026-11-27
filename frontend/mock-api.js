/*
 * mock-api.js — an in-browser fake of the backend described in API_CONTRACT.md.
 *
 * It exists so the interviewer can demo the page without a server, and so the
 * candidate can see the expected behaviour (status codes, ProblemDetails shapes,
 * sold-out 409s, optimistic-concurrency 409s, idempotent POST) before building
 * the real ASP.NET Core API. Data lives in localStorage; "Reset mock data" reseeds it.
 */
window.MockServer = (function () {
  'use strict';

  const LS_KEY = 'stayfinder.mockdb.v1';
  const DAY = 86400000;

  // ---------- date helpers (dates are 'YYYY-MM-DD', compared as whole days) ----------
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  function toDays(s) {
    if (!ISO.test(s || '')) return NaN;
    const [y, m, d] = s.split('-').map(Number);
    const t = Date.UTC(y, m - 1, d);
    const back = new Date(t);
    return back.getUTCDate() === d && back.getUTCMonth() === m - 1 ? t / DAY : NaN;
  }
  function todayDays() {
    const n = new Date();
    return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) / DAY;
  }
  const fromDays = days => new Date(days * DAY).toISOString().slice(0, 10);

  // ---------- seed ----------
  function seed() {
    const hotels = [
      [1, 'Harborview Suites', 'Seattle', 4, [['Standard King', 2, 189, 3], ['Double Queen', 4, 219, 2], ['Penthouse Suite', 4, 520, 1]]],
      [2, 'Pike Street Inn', 'Seattle', 3, [['Queen Room', 2, 149, 2], ['Twin Room', 2, 139, 2]]],
      [3, 'Pioneer Square Boutique', 'Seattle', 4, []], // no room types yet -> minPrice null (LEFT JOIN case)
      [4, 'Lone Star Lodge', 'Austin', 3, [['King Room', 2, 129, 3], ['Family Room', 5, 179, 1]]],
      [5, 'Congress Avenue Hotel', 'Austin', 5, [['Deluxe King', 2, 349, 2], ['Executive Suite', 3, 499, 1]]],
      [6, 'Lakeshore Grand', 'Chicago', 4, [['City View King', 2, 239, 3], ['Lake View Double', 4, 289, 2]]],
      [7, 'Wicker Park Rooms', 'Chicago', 2, [['Basic Double', 2, 89, 4]]],
      [8, 'Midtown Plaza', 'New York', 4, [['Classic Queen', 2, 279, 3], ['Two Double Beds', 4, 329, 2], ['Junior Suite', 3, 449, 1]]],
      [9, 'Brooklyn Loft House', 'New York', 3, [['Loft Studio', 3, 199, 2]]],
      [10, 'Ocean Drive Resort', 'Miami', 5, [['Ocean King', 2, 399, 2], ['Ocean Suite', 4, 650, 1]]],
      [11, 'Little Havana Guesthouse', 'Miami', 1, [['Private Room', 2, 59, 2]]],
    ];
    const db = { hotels: [], roomTypes: [], reservations: [], idempotency: {}, seq: 100 };
    let rtId = 1;
    for (const [id, name, city, starRating, rooms] of hotels) {
      db.hotels.push({ id, name, city, starRating });
      for (const [rtName, capacity, nightlyRate, totalRooms] of rooms) {
        db.roomTypes.push({ id: rtId++, hotelId: id, name: rtName, capacity, nightlyRate, totalRooms });
      }
    }
    const t = todayDays();
    const mk = (roomTypeId, inOff, outOff, status, createdOff) => {
      const rt = db.roomTypes.find(r => r.id === roomTypeId);
      const nights = outOff - inOff;
      db.reservations.push({
        id: uuid(), confirmationCode: code(), hotelId: rt.hotelId, roomTypeId,
        checkIn: fromDays(t + inOff), checkOut: fromDays(t + outOff), guests: 2,
        guestName: 'Demo Guest', guestEmail: 'demo@example.com',
        totalPrice: round2(rt.nightlyRate * nights), status,
        createdAt: new Date(Date.now() - createdOff * DAY).toISOString(),
        cancelledAt: status === 'Cancelled' ? new Date().toISOString() : null,
        version: nextVersion(db),
      });
    };
    mk(3, 14, 17, 'Confirmed', 3);  // Penthouse Suite (1 room) sold out for these nights
    mk(9, 30, 32, 'Confirmed', 2);
    mk(13, 5, 6, 'Cancelled', 10);
    return db;
  }

  function load() { try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch { return null; } }
  function persist(d) { try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch { /* ignore */ } return d; }

  // ---------- small utils ----------
  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
  function code() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = 'SF';
    for (let i = 0; i < 6; i++) s += chars[(Math.random() * chars.length) | 0];
    return s;
  }
  const round2 = n => Math.round(n * 100) / 100;
  const nextVersion = d => btoa('rv:' + (++d.seq)); // opaque, like a base64 SQL Server rowversion
  const clone = o => JSON.parse(JSON.stringify(o));
  const int = v => (v === null || v === '' || v === undefined ? undefined : Number(v));
  const isInt = v => Number.isInteger(v);

  function delay(signal) {
    const ms = 150 + Math.random() * 350;
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) {
        if (signal.aborted) { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }
        signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
      }
    });
  }

  let db = load() || persist(seed());

  // ---------- ProblemDetails helpers ----------
  const problem = (status, title, detail) => ({ status, body: { type: `https://httpstatuses.io/${status}`, title, status, detail } });
  const validation = errors => ({
    status: 400,
    body: { type: 'https://tools.ietf.org/html/rfc9110#section-15.5.1', title: 'One or more validation errors occurred.', status: 400, errors },
  });
  function addErr(errors, field, msg) { (errors[field] = errors[field] || []).push(msg); }

  // ---------- domain helpers ----------
  function validateStay(errors, checkIn, checkOut, guests) {
    const ci = toDays(checkIn), co = toDays(checkOut);
    if (isNaN(ci)) addErr(errors, 'checkIn', 'checkIn is required and must be a valid date (yyyy-MM-dd).');
    if (isNaN(co)) addErr(errors, 'checkOut', 'checkOut is required and must be a valid date (yyyy-MM-dd).');
    if (!isNaN(ci) && ci < todayDays()) addErr(errors, 'checkIn', 'checkIn cannot be in the past.');
    if (!isNaN(ci) && !isNaN(co)) {
      if (co <= ci) addErr(errors, 'checkOut', 'checkOut must be after checkIn.');
      else if (co - ci > 30) addErr(errors, 'checkOut', 'A stay cannot exceed 30 nights.');
    }
    if (!isInt(guests) || guests < 1 || guests > 10) addErr(errors, 'guests', 'guests must be between 1 and 10.');
    return { ci, co, nights: co - ci };
  }

  // Available rooms = TotalRooms - max(rooms booked on any single night of the stay).
  function availableCount(rt, ci, co) {
    let min = rt.totalRooms;
    for (let d = ci; d < co; d++) {
      const booked = db.reservations.filter(r =>
        r.roomTypeId === rt.id && r.status === 'Confirmed' && toDays(r.checkIn) <= d && d < toDays(r.checkOut)).length;
      min = Math.min(min, rt.totalRooms - booked);
    }
    return Math.max(0, min);
  }

  function toDto(r) {
    const h = db.hotels.find(x => x.id === r.hotelId);
    const rt = db.roomTypes.find(x => x.id === r.roomTypeId);
    return {
      id: r.id, confirmationCode: r.confirmationCode,
      hotelId: r.hotelId, hotelName: h.name, roomTypeId: r.roomTypeId, roomTypeName: rt.name,
      checkIn: r.checkIn, checkOut: r.checkOut, nights: toDays(r.checkOut) - toDays(r.checkIn),
      guests: r.guests, guestName: r.guestName, guestEmail: r.guestEmail,
      totalPrice: r.totalPrice, status: r.status,
      createdAt: r.createdAt, cancelledAt: r.cancelledAt, version: r.version,
    };
  }

  function paging(query, errors) {
    const page = int(query.get('page')) ?? 1;
    const pageSize = int(query.get('pageSize')) ?? 10;
    if (!isInt(page) || page < 1) addErr(errors, 'page', 'page must be >= 1.');
    if (!isInt(pageSize) || pageSize < 1 || pageSize > 50) addErr(errors, 'pageSize', 'pageSize must be between 1 and 50.');
    return { page, pageSize };
  }
  const pageOf = (all, page, pageSize) => ({
    items: all.slice((page - 1) * pageSize, page * pageSize), page, pageSize, totalCount: all.length,
  });

  // ---------- handlers ----------
  function listHotels({ query }) {
    const errors = {};
    const q = (query.get('q') || '').trim().toLowerCase();
    const city = (query.get('city') || '').trim().toLowerCase();
    const { page, pageSize } = paging(query, errors);
    if (Object.keys(errors).length) return validation(errors);

    const rows = db.hotels
      .filter(h => !q || h.name.toLowerCase().includes(q))
      .filter(h => !city || h.city.toLowerCase() === city)
      .map(h => {
        const prices = db.roomTypes.filter(rt => rt.hotelId === h.id).map(rt => rt.nightlyRate);
        return { ...h, minPrice: prices.length ? Math.min(...prices) : null }; // null = no room types (LEFT JOIN)
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id); // unique tiebreaker for stable paging
    return { status: 200, body: pageOf(rows, page, pageSize) };
  }

  function availability({ params, query }) {
    const hotelId = Number(params[0]);
    const hotel = db.hotels.find(h => h.id === hotelId);
    if (!hotel) return problem(404, 'Not Found', `Hotel ${params[0]} was not found.`);
    const errors = {};
    const checkIn = query.get('checkIn'), checkOut = query.get('checkOut');
    const guests = int(query.get('guests')) ?? 1;
    const { ci, co, nights } = validateStay(errors, checkIn, checkOut, guests);
    if (Object.keys(errors).length) return validation(errors);

    const rooms = db.roomTypes
      .filter(rt => rt.hotelId === hotelId)
      .sort((a, b) => a.nightlyRate - b.nightlyRate)
      .map(rt => ({
        roomTypeId: rt.id, name: rt.name, capacity: rt.capacity, nightlyRate: rt.nightlyRate,
        totalPrice: round2(rt.nightlyRate * nights), available: availableCount(rt, ci, co),
      }));
    return { status: 200, body: { hotelId, hotelName: hotel.name, checkIn, checkOut, nights, guests, rooms } };
  }

  function createReservation({ body, headers }) {
    const key = headerValue(headers, 'Idempotency-Key');
    if (key && db.idempotency[key]) {
      // Replay: same key -> same result, no second booking.
      const existing = db.reservations.find(r => r.id === db.idempotency[key]);
      if (existing) return { status: 201, body: toDto(existing) };
    }

    body = body || {};
    const errors = {};
    const guestName = typeof body.guestName === 'string' ? body.guestName.trim() : '';
    const guestEmail = typeof body.guestEmail === 'string' ? body.guestEmail.trim().toLowerCase() : '';
    if (!guestName) addErr(errors, 'guestName', 'guestName is required.');
    else if (guestName.length > 100) addErr(errors, 'guestName', 'guestName must be 100 characters or fewer.');
    if (!guestEmail) addErr(errors, 'guestEmail', 'guestEmail is required.');
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) addErr(errors, 'guestEmail', 'guestEmail is not a valid email address.');
    if (!isInt(body.hotelId)) addErr(errors, 'hotelId', 'hotelId is required.');
    if (!isInt(body.roomTypeId)) addErr(errors, 'roomTypeId', 'roomTypeId is required.');
    const { ci, co, nights } = validateStay(errors, body.checkIn, body.checkOut, body.guests);
    if (Object.keys(errors).length) return validation(errors);

    const hotel = db.hotels.find(h => h.id === body.hotelId);
    const rt = db.roomTypes.find(r => r.id === body.roomTypeId && r.hotelId === body.hotelId);
    if (!hotel || !rt) return problem(404, 'Not Found', 'Hotel or room type was not found.');
    if (body.guests > rt.capacity) return validation({ guests: [`${rt.name} sleeps at most ${rt.capacity} guests.`] });
    if (availableCount(rt, ci, co) < 1) return problem(409, 'Sold out', `No ${rt.name} rooms are left for the selected dates.`);

    const r = {
      id: uuid(), confirmationCode: code(), hotelId: hotel.id, roomTypeId: rt.id,
      checkIn: body.checkIn, checkOut: body.checkOut, guests: body.guests,
      guestName, guestEmail, totalPrice: round2(rt.nightlyRate * nights),
      status: 'Confirmed', createdAt: new Date().toISOString(), cancelledAt: null, version: nextVersion(db),
    };
    db.reservations.push(r);
    if (key) db.idempotency[key] = r.id;
    persist(db);
    return { status: 201, body: toDto(r) };
  }

  function listReservations({ query }) {
    const errors = {};
    const email = (query.get('email') || '').trim().toLowerCase();
    const status = query.get('status') || '';
    const { page, pageSize } = paging(query, errors);
    if (!email) addErr(errors, 'email', 'email is required.');
    if (status && !['Confirmed', 'Cancelled'].includes(status)) addErr(errors, 'status', "status must be 'Confirmed' or 'Cancelled'.");
    if (Object.keys(errors).length) return validation(errors);

    const rows = db.reservations
      .filter(r => r.guestEmail === email && (!status || r.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(toDto);
    return { status: 200, body: pageOf(rows, page, pageSize) };
  }

  function cancelReservation({ params, body }) {
    const r = db.reservations.find(x => x.id === params[0]);
    if (!r) return problem(404, 'Not Found', `Reservation ${params[0]} was not found.`);
    if (!body || typeof body.version !== 'string' || !body.version) return validation({ version: ['version is required.'] });
    if (body.version !== r.version) return problem(409, 'Concurrency conflict', 'The reservation was modified by someone else. Reload and try again.');
    if (r.status === 'Cancelled') return problem(422, 'Cannot cancel', 'The reservation is already cancelled.');
    if (toDays(r.checkIn) <= todayDays()) return problem(422, 'Cannot cancel', 'Reservations cannot be cancelled on or after the check-in date.');
    r.status = 'Cancelled';
    r.cancelledAt = new Date().toISOString();
    r.version = nextVersion(db);
    persist(db);
    return { status: 200, body: toDto(r) };
  }

  function headerValue(headers, name) {
    const k = Object.keys(headers || {}).find(h => h.toLowerCase() === name.toLowerCase());
    return k ? headers[k] : undefined;
  }

  const routes = [
    ['GET', /^\/api\/hotels$/, listHotels],
    ['GET', /^\/api\/hotels\/([^/]+)\/availability$/, availability],
    ['POST', /^\/api\/reservations$/, createReservation],
    ['GET', /^\/api\/reservations$/, listReservations],
    ['POST', /^\/api\/reservations\/([^/]+)\/cancel$/, cancelReservation],
  ];

  async function handle({ method, url, body, headers, signal }) {
    await delay(signal);
    const u = new URL(url, 'http://mock.local');
    for (const [m, re, fn] of routes) {
      const match = u.pathname.match(re);
      if (match && m === method) {
        db = load() || db; // pick up changes made in other tabs (lets you demo the 409 concurrency case)
        const params = match.slice(1).map(decodeURIComponent);
        return clone(fn({ params, query: u.searchParams, body: body === undefined ? undefined : clone(body), headers }));
      }
    }
    return problem(404, 'Not Found', `No route for ${method} ${u.pathname}`);
  }

  return {
    handle,
    reset() { db = persist(seed()); },
  };
})();
