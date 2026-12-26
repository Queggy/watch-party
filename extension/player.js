// Finds the main video in this frame, reports what the person does, and follows the party.
(() => {
  if (window.__watchParty) return;
  window.__watchParty = true;

  const port = chrome.runtime.connect({ name: 'player' });
  let video = null;
  let media = 0; // counts videos, so an instruction for an old one is ignored
  let known = false; // the video's length is known and announced
  let target = null;
  let synced = false; // has followed the party at least once
  let ownSeek = null;
  let seekTimer = null;
  let lackingSince = null;
  let lastJump = 0;
  let status = { stalled: false, blocked: false };
  let lastArea = 0;

  const send = (msg) => { try { port.postMessage(msg); } catch { stop(); } };
  const area = (v) => { const r = v.getBoundingClientRect(); return r.width * r.height; };
  const targetNow = () => {
    const t = target.running ? target.time + (Date.now() - target.at) / 1000 : target.time;
    return Math.max(0, Number.isFinite(video.duration) ? Math.min(t, video.duration) : t);
  };
  function setStatus(change) {
    const next = { ...status, ...change };
    if (next.stalled === status.stalled && next.blocked === status.blocked) return;
    status = next;
    send({ type: 'status', ...status });
  }

  // Players can sit inside shadow roots, which querySelectorAll doesn't enter.
  function findVideos(root, found = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el instanceof HTMLVideoElement) found.push(el);
      if (el.shadowRoot) findVideos(el.shadowRoot, found);
    }
    return found;
  }
  function look() {
    const videos = [...document.querySelectorAll('video')];
    const all = videos.length ? videos : findVideos(document);
    const best = all.reduce((a, b) => (!a || area(b) > area(a) ? b : a), null);
    if (video?.isConnected && (!best || area(video) * 2 >= area(best))) return;
    if (best !== video) attach(best);
  }

  const handlers = {
    loadedmetadata: announce,
    emptied() { known = false; reset(); },
    play() { if (acting() && !video.paused && !target.running) act('play'); },
    pause() {
      if (!acting() || !video.paused || video.ended || !target.running) return;
      if (document.hidden && video.muted) return; // Chrome saving power
      act('pause');
    },
    seeking() {
      if (!acting()) return;
      if (ownSeek !== null && Math.abs(video.currentTime - ownSeek) < 0.5) return;
      clearTimeout(seekTimer);
      seekTimer = setTimeout(() => { // wait for scrubbing to settle
        seekTimer = null;
        if (acting() && Math.abs(video.currentTime - targetNow()) > 1) act('seek');
      }, 250);
    },
  };
  const acting = () => known && synced && target;

  function act(kind) {
    const time = video.currentTime;
    // Assume it worked. The host's reply corrects this if not.
    target = { ...target, time, at: Date.now(), running: kind === 'seek' ? target.running : kind === 'play' };
    send({ type: 'action', kind, time });
  }
  function reset() {
    target = null;
    synced = false;
    ownSeek = null;
    lackingSince = null;
    clearTimeout(seekTimer);
    seekTimer = null;
  }
  function detach() {
    if (!video) return;
    for (const [name, fn] of Object.entries(handlers)) video.removeEventListener(name, fn);
    video.playbackRate = 1;
  }
  function attach(next) {
    detach();
    video = next;
    known = false;
    reset();
    if (!video) return send({ type: 'video', video: null });
    for (const [name, fn] of Object.entries(handlers)) video.addEventListener(name, fn);
    if (video.readyState >= 1) announce();
  }
  function announce() {
    media++;
    known = true;
    reset();
    status = { stalled: false, blocked: false };
    lastArea = area(video);
    send({
      type: 'video',
      video: {
        media, area: lastArea, time: video.currentTime, paused: video.paused,
        duration: Number.isFinite(video.duration) ? video.duration : -1,
      },
    });
  }

  function follow() {
    if (!known || !target || seekTimer !== null) return;
    const goal = targetNow();
    const atEnd = Number.isFinite(video.duration) && goal >= video.duration - 0.3;
    if (!video.seeking && !(atEnd && video.ended)) {
      const fix = WP.correction(video.currentTime, goal, target.running);
      // Give a slow connection time to load before jumping again.
      if (fix.seek !== null && (!target.running || Date.now() - lastJump > 3000)) {
        lastJump = Date.now();
        ownSeek = fix.seek;
        video.currentTime = fix.seek;
      }
      if (Math.abs(video.playbackRate - fix.rate) > 0.005) video.playbackRate = fix.rate;
    }
    if (target.running && video.paused && !atEnd) {
      video.play().then(() => setStatus({ blocked: false }), (e) => {
        if (e.name === 'NotAllowedError') setStatus({ blocked: true });
      });
    } else if (!target.running && !video.paused) video.pause();
    synced = true;
  }
  function checkStall() {
    if (!known || !target) return;
    const lacking = (target.running || target.held) && video.readyState < 3 && !video.ended && !status.blocked;
    if (!lacking) lackingSince = null;
    else lackingSince ??= Date.now();
    setStatus({ stalled: lacking && Date.now() - lackingSince > 600 });
  }

  let ticks = 0;
  const timer = setInterval(() => {
    if (ticks++ % 4 === 0) {
      look();
      if (known && Math.abs(area(video) - lastArea) > 1) {
        lastArea = area(video);
        send({ type: 'area', area: lastArea });
      }
    }
    checkStall();
    follow();
  }, 250);
  // Chrome refuses to start sound until the person has clicked the page.
  const onClick = () => { if (status.blocked) follow(); };
  document.addEventListener('click', onClick, true);

  function stop() {
    clearInterval(timer);
    document.removeEventListener('click', onClick, true);
    detach();
    video = null;
    known = false;
    window.__watchParty = false;
  }
  port.onMessage.addListener((msg) => {
    if (msg.type !== 'target' || msg.media !== media || !known) return;
    target = { time: msg.time, at: msg.at, running: msg.running, held: msg.held };
    follow();
  });
  port.onDisconnect.addListener(stop);
  look();
})();
