/* Shared helpers for Kiek tai kainuoja?! — no build step, plain browser JS */
(function () {
  const GP = {};
  GP.ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  GP.DURATION_MS = 20000;
  GP.STAGES = 5;
  GP.PER_STAGE = 20;
  GP.TOTAL = 100;
  GP.TOPIC_ROOT = 'onemancompany/kiek-tai-kainuoja/v1';
  GP.BROKER = 'wss://broker.emqx.io:8084/mqtt';

  GP.topics = function (room) {
    const base = GP.TOPIC_ROOT + '/' + String(room || '').toUpperCase();
    return {
      base,
      state: base + '/state',
      join: base + '/join',
      answer: base + '/answer',
      notice: base + '/notice',
      hb: base + '/hb'
    };
  };

  GP.uuid = function () {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  };

  GP.makeRoom = function () {
    let s = '';
    const arr = new Uint32Array(4);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    for (let i = 0; i < 4; i++) {
      const v = window.crypto && crypto.getRandomValues ? arr[i] : Math.floor(Math.random() * 4294967296);
      s += GP.ROOM_ALPHABET[v % GP.ROOM_ALPHABET.length];
    }
    return s;
  };

  GP.cleanRoom = function (v) {
    return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  };

  GP.cleanName = function (v) {
    return String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 22);
  };
  GP.normName = function (v) {
    return GP.cleanName(v).toLocaleLowerCase('lt');
  };

  GP.playerUrl = function (room) {
    const u = new URL('play.html', location.href);
    u.search = '?room=' + encodeURIComponent(GP.cleanRoom(room));
    u.hash = '';
    return u.href;
  };
  GP.screenUrl = function (room) {
    const u = new URL('screen.html', location.href);
    u.search = '?room=' + encodeURIComponent(GP.cleanRoom(room));
    u.hash = '';
    return u.href;
  };

  GP.localGet = function (key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) { return fallback; }
  };
  GP.localSet = function (key, val) {
    try { localStorage.setItem(key, val); } catch (e) {}
  };
  GP.localRemove = function (key) {
    try { localStorage.removeItem(key); } catch (e) {}
  };

  GP.formatEUR = function (cents, compact) {
    if (cents === null || cents === undefined || isNaN(cents)) return '—';
    const neg = cents < 0; cents = Math.abs(Math.round(cents));
    const whole = Math.floor(cents / 100);
    const frac = String(cents % 100).padStart(2, '0');
    const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    if (compact && frac === '00') return (neg ? '−' : '') + grouped + '\u00a0€';
    return (neg ? '−' : '') + grouped + ',' + frac + '\u00a0€';
  };

  GP.parseGuessCents = function (input) {
    let s = String(input || '').trim().replace(/\s+/g, '').replace(/€/g, '').replace(',', '.');
    if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) return null;
    const n = Number(s);
    if (!isFinite(n)) return null;
    const cents = Math.round(n * 100);
    if (cents < 1 || cents > 9999999) return null; // 0.01 € – 99 999.99 €
    return cents;
  };

  GP.initials = function (name) {
    const p = String(name || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  };

  GP.escapeHTML = function (s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  GP.avatarColor = function (name) {
    const palette = ['#ffcb45', '#ff6b6b', '#6ee7b7', '#7aa2ff', '#c084fc', '#fb923c', '#38bdf8', '#f472b6'];
    let h = 0; for (const c of String(name || 'x')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return palette[h % palette.length];
  };

  // Convert host-authored endsAt (host epoch ms) into a local deadline, accounting for host clock skew
  // and network delay. Called right when a state message arrives.
  GP.applyStateClock = function (state) {
    if (!state || typeof state !== 'object') return state;
    if (state.phase === 'question' && !state.paused && state.endsAt) {
      const hostNow = Number(state.serverNow) || Date.now();
      state._localEndsAt = Date.now() + Math.max(0, Number(state.endsAt) - hostNow);
    } else {
      state._localEndsAt = 0;
    }
    return state;
  };

  GP.remainingMs = function (state) {
    if (!state) return 0;
    if (state.phase !== 'question') return 0;
    if (state.paused) return Math.max(0, Number(state.remainingMs) || 0);
    if (!state._localEndsAt) return 0;
    return Math.max(0, state._localEndsAt - Date.now());
  };
  GP.remainingSec = function (state) {
    const ms = GP.remainingMs(state);
    return ms <= 0 ? 0 : Math.ceil(ms / 1000);
  };

  GP.connectMQTT = function (clientId, handlers) {
    if (typeof mqtt === 'undefined') throw new Error('MQTT biblioteka neįkelta');
    const client = mqtt.connect(GP.BROKER, {
      clientId: clientId,
      clean: true,
      reconnectPeriod: 1800,
      connectTimeout: 12000,
      keepalive: 25,
      protocolVersion: 4
    });
    if (handlers) {
      if (handlers.onConnect) client.on('connect', handlers.onConnect);
      if (handlers.onReconnect) client.on('reconnect', handlers.onReconnect);
      if (handlers.onOffline) client.on('offline', handlers.onOffline);
      if (handlers.onClose) client.on('close', handlers.onClose);
      if (handlers.onError) client.on('error', handlers.onError);
    }
    return client;
  };

  GP.makeQR = function (text, sizePx) {
    // qrcode-generator is loaded from vendor/qrcode.js (global "qrcode")
    if (typeof qrcode === 'undefined') return '';
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 8, margin: 4, scalable: true, alt: 'QR kodas' })
      .replace('<svg ', '<svg style="width:100%;height:100%;display:block" ');
  };

  GP.toast = function (message, kind) {
    let el = document.getElementById('gp-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gp-toast';
      el.className = 'gp-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.dataset.kind = kind || 'info';
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2800);
  };

  GP.publishJSON = function (client, topic, obj, opts) {
    try { client.publish(topic, JSON.stringify(obj), opts || { qos: 0 }); } catch (e) {}
  };

  window.GP = GP;
})();
