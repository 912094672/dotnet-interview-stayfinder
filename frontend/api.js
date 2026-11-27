/*
 * api.js — the ONLY place the UI talks to the backend.
 *
 * - Builds URLs from a configurable base URL (stored in localStorage).
 * - Sends/receives JSON; non-2xx responses are thrown as ApiError carrying the
 *   RFC 7807 ProblemDetails body so the UI can show `title`, `detail` and `errors`.
 * - When "mock mode" is on, requests are routed to MockServer (mock-api.js)
 *   instead of fetch(), so the page works with no backend at all.
 * - Every request is reported through Api.onLog for the on-page request log.
 */
window.Api = (function () {
  'use strict';

  const LS_BASE = 'stayfinder.baseUrl';
  const LS_MOCK = 'stayfinder.mock';
  const read = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };

  const settings = {
    get baseUrl() { return (read(LS_BASE) || 'https://localhost:5001').replace(/\/+$/, ''); },
    set baseUrl(v) { write(LS_BASE, v); },
    get mock() { const v = read(LS_MOCK); return v === null ? true : v === 'true'; },
    set mock(v) { write(LS_MOCK, String(v)); },
  };

  class ApiError extends Error {
    constructor(status, problem) {
      super((problem && problem.title) || `HTTP ${status}`);
      this.name = 'ApiError';
      this.status = status;          // 0 = network failure (server down, CORS blocked, bad cert)
      this.problem = problem || {};  // ProblemDetails: { type, title, status, detail, errors }
    }
  }

  function buildQuery(query) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== '') p.append(k, v);
    }
    const s = p.toString();
    return s ? `?${s}` : '';
  }

  async function request(method, path, { query, body, headers = {}, signal } = {}) {
    const url = path + buildQuery(query);
    const started = performance.now();
    const mock = settings.mock;
    let status = 0;
    let data = null;

    try {
      if (mock) {
        const res = await window.MockServer.handle({ method, url, body, headers, signal });
        status = res.status;
        data = res.body;
      } else {
        const res = await fetch(settings.baseUrl + url, {
          method,
          headers: {
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...headers,
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal,
        });
        status = res.status;
        const text = await res.text();
        if (text) {
          try { data = JSON.parse(text); } catch { data = { title: text }; }
        }
      }
    } catch (e) {
      const ms = Math.round(performance.now() - started);
      if (e.name === 'AbortError') {
        log({ method, url, status: 0, note: 'aborted', ms, mock });
        throw e;
      }
      log({ method, url, status: 0, note: 'network error', ms, mock });
      throw new ApiError(0, {
        title: 'Network error',
        detail: mock ? e.message
          : `Could not reach ${settings.baseUrl}. Is the API running, is the HTTPS dev cert trusted, and is CORS enabled?`,
      });
    }

    log({ method, url, status, ms: Math.round(performance.now() - started), mock });
    if (status < 200 || status >= 300) throw new ApiError(status, data);
    return data;
  }

  function log(entry) {
    if (typeof api.onLog === 'function') api.onLog(entry);
  }

  const api = {
    settings,
    ApiError,
    onLog: null,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts = {}) => request('POST', path, { ...opts, body }),
  };
  return api;
})();
