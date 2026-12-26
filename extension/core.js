// Party rules. No browser features here, so tests/core_test.js can run it alone.
(() => {
  const STALL_LIMIT_MS = 30000;
  const ADOPT_WITHIN_S = 5;
  const CODE_LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I

  // The host's single source of truth: playing or paused, and where.
  class Room {
    constructor(now) {
      this.paused = true;
      this.time = 0;
      this.stamp = now;
      this.stalls = new Map(); // member id -> when they stalled
      this.skipped = new Set(); // stalled too long, no longer waited for
    }
    get running() { return !this.paused && this.stalls.size === 0; }
    get held() { return !this.paused && this.stalls.size > 0; }

    position(now) {
      return this.running ? this.time + (now - this.stamp) / 1000 : this.time;
    }
    // Must run before anything that changes `running`.
    freeze(now) {
      this.time = this.position(now);
      this.stamp = now;
    }
    load(time, paused, now) {
      this.time = time;
      this.stamp = now;
      this.paused = paused;
    }
    act(kind, time, now) {
      if (!['play', 'pause', 'seek'].includes(kind)) return false;
      if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return false;
      this.freeze(now);
      if (kind === 'seek' || Math.abs(time - this.time) < ADOPT_WITHIN_S) this.time = time;
      if (kind !== 'seek') this.paused = kind === 'pause';
      return true;
    }
    stall(id, stalled, now) {
      if (stalled) {
        if (this.stalls.has(id) || this.skipped.has(id)) return false;
        this.freeze(now);
        this.stalls.set(id, now);
        return true;
      }
      this.skipped.delete(id);
      if (!this.stalls.has(id)) return false;
      this.freeze(now);
      this.stalls.delete(id);
      return true;
    }
    expire(now) {
      const late = [...this.stalls].filter(([, since]) => now - since > STALL_LIMIT_MS).map(([id]) => id);
      if (late.length) this.freeze(now);
      for (const id of late) {
        this.stalls.delete(id);
        this.skipped.add(id);
      }
      return late;
    }
    remove(id, now) {
      this.stall(id, false, now);
    }
  }

  // How a video should move from `current` towards `target` (seconds).
  function correction(current, target, running) {
    const gap = target - current;
    if (!running) return { seek: Math.abs(gap) > 0.3 ? target : null, rate: 1 };
    if (Math.abs(gap) > 2) return { seek: target, rate: 1 };
    if (Math.abs(gap) < 0.12) return { seek: null, rate: 1 };
    return { seek: null, rate: 1 + Math.max(-0.08, Math.min(0.08, gap * 0.15)) };
  }

  // Estimates how far the host's clock is ahead of ours.
  class Clock {
    constructor() { this.samples = []; }
    sample(sent, hostTime, received) {
      const trip = received - sent;
      this.samples.push({ trip, offset: hostTime + trip / 2 - received });
      if (this.samples.length > 10) this.samples.shift();
    }
    get offset() {
      if (!this.samples.length) return 0;
      return this.samples.reduce((a, b) => (b.trip < a.trip ? b : a)).offset;
    }
  }

  function cleanText(value, max) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  }
  // A page to share: web addresses only, without any sign-in details in them.
  function cleanPage(page) {
    if (typeof page?.url !== 'string' || page.url.length > 2000) return null;
    let url;
    try { url = new URL(page.url); } catch { return null; }
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    url.username = '';
    url.password = '';
    return { url: url.href, title: cleanText(page.title, 120) || url.hostname };
  }
  function cleanCode(value) {
    const code = String(value).toUpperCase().replace(/[\s-]/g, '');
    return code.length === 8 && [...code].every((c) => CODE_LETTERS.includes(c)) ? code : null;
  }
  function newCode() {
    const pick = () => (globalThis.crypto
      ? crypto.getRandomValues(new Uint8Array(1))[0] % 32
      : Math.floor(Math.random() * 32));
    return Array.from({ length: 8 }, () => CODE_LETTERS[pick()]).join('');
  }
  function uniqueName(name, taken) {
    let result = name;
    for (let n = 2; taken.includes(result); n++) result = `${name} ${n}`;
    return result;
  }

  globalThis.WP = { Room, Clock, correction, cleanText, cleanPage, cleanCode, newCode, uniqueName };
})();
