// Runs the party from a hidden page. Talks to the panel, the tab's video, and friends.
(() => {
  const { Room, Clock, cleanText, cleanPage, cleanCode, uniqueName } = WP;
  const NAME_MAX = 24, CHAT_MAX = 500, LOG_MAX = 200;
  const panels = new Set();
  const frames = new Map(); // port -> { tabId, video, status }
  let active = null; // the frame whose video is in the party
  let party = null;
  let notice = '';
  let latest = null; // the page the party's tab is on
  let pageTimer = null;

  // ---- Panel ----
  function view() {
    const status = active && frames.get(active)?.status;
    return {
      type: 'view',
      phase: party?.phase || 'idle',
      host: party?.isHost || false,
      code: party?.code || '',
      me: party?.name || '',
      members: party?.members || [],
      waiting: party?.waiting || [],
      paused: party?.paused ?? true,
      log: party?.log || [],
      video: !!active,
      page: party?.page || null,
      blocked: !!status?.blocked,
      notice,
    };
  }
  function render() {
    const v = view();
    panels.forEach((p) => p.postMessage(v));
  }
  function log(entry) {
    if (!party) return;
    party.log.push({ ...entry, id: ++party.logId });
    if (party.log.length > LOG_MAX) party.log.shift();
  }
  const commands = {
    create: ({ name, tabId }) => createParty(cleanText(name, NAME_MAX) || 'Host', tabId),
    join: ({ name, code, tabId }) => joinParty(cleanText(name, NAME_MAX) || 'Friend', cleanCode(code), tabId),
    chat: ({ text }) => {
      const clean = cleanText(text, CHAT_MAX);
      if (clean) party?.chat(clean);
    },
    tab: ({ tabId }) => useTab(tabId),
    leave: () => leave(''),
  };

  function useTab(tabId) {
    if (!party || party.tabId === tabId) return;
    party.tabId = tabId;
    latest = null;
    for (const [port, f] of frames) if (f.tabId !== tabId) { port.disconnect(); frames.delete(port); }
    pickActive();
    render();
  }
  function leave(message) {
    const old = party;
    party = null;
    latest = null;
    clearTimeout(pageTimer);
    notice = message;
    old?.stop();
    active = null;
    frames.forEach((_, port) => port.disconnect());
    frames.clear();
    chrome.runtime.sendMessage({ bg: 'unwatch' }).catch(() => {});
    render();
  }

  // ---- Page link ----
  // Some sites change address before the video goes, so wait a moment and
  // only share pages that turn out to have a video.
  chrome.runtime.onMessage.addListener(({ page }, sender) => {
    if (sender.id !== chrome.runtime.id || !page || page.tabId !== party?.tabId) return;
    latest = cleanPage(page);
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => { if (active) party?.pageChanged?.(latest); }, 1500);
  });

  // ---- Video ----
  function pickActive() {
    const withVideo = [...frames].filter(([, f]) => f.video);
    const biggest = withVideo.reduce((a, b) => (!a || b[1].video.area > a[1].video.area ? b : a), null);
    const current = active && frames.get(active)?.video;
    // Stay with the current video unless another is clearly the main one.
    if (current && current.area * 2 >= biggest[1].video.area) return;
    active = biggest ? biggest[0] : null;
    if (active) party?.videoLoaded(frames.get(active).video);
    else {
      party?.setStalled(false);
      party?.pageChanged?.(null);
    }
  }
  function aim() {
    const f = active && frames.get(active);
    if (!f || !party?.target) return;
    const t = party.target();
    if (t) active.postMessage({ type: 'target', media: f.video.media, ...t });
  }
  function onFrame(port) {
    const tabId = port.sender.tab?.id;
    if (!party || tabId === undefined || tabId !== party.tabId) { port.disconnect(); return; }
    const f = { tabId, video: null, status: {} };
    latest = cleanPage(port.sender.tab) || latest;
    frames.set(port, f);
    port.onDisconnect.addListener(() => {
      frames.delete(port);
      if (active === port) { active = null; pickActive(); render(); }
    });
    port.onMessage.addListener((msg) => {
      if (!party || !frames.has(port)) return;
      if (msg.type === 'video') {
        f.video = msg.video;
        f.status = {};
        if (active === port && f.video) party.videoLoaded(f.video);
        else pickActive();
      } else if (msg.type === 'area' && f.video) {
        f.video.area = msg.area;
        pickActive();
      } else if (port === active && msg.type === 'status') {
        f.status = msg;
        party.setStalled(!!msg.stalled);
      } else if (port === active && msg.type === 'action') {
        party.act(msg.kind, msg.time);
        return;
      } else return;
      render();
    });
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.sender?.id !== chrome.runtime.id) return;
    if (port.name === 'player') onFrame(port);
    if (port.name !== 'panel') return;
    panels.add(port);
    port.onDisconnect.addListener(() => panels.delete(port));
    port.onMessage.addListener((msg) => {
      if (Object.hasOwn(commands, msg.cmd)) commands[msg.cmd](msg);
    });
    port.postMessage(view());
  });

  // ---- Shared ----
  const base = (name, tabId, isHost) => ({
    name, tabId, isHost, code: '', phase: 'connecting', members: [], waiting: [], paused: true, log: [], logId: 0, page: null,
  });
  const verbs = { play: 'pressed play', pause: 'paused' };
  const clockText = (s) => {
    const t = Math.floor(s), h = Math.floor(t / 3600);
    const mm = String(Math.floor(t / 60) % 60).padStart(h ? 2 : 1, '0');
    return `${h ? h + ':' : ''}${mm}:${String(t % 60).padStart(2, '0')}`;
  };

  // ---- Host ----
  function createParty(name, tabId) {
    if (party) return;
    notice = '';
    const room = new Room(Date.now());
    const guests = new Map(); // link -> { id, name }
    let nextId = 1, duration = null;
    const names = () => new Map([['host', p.name], ...[...guests.values()].map((g) => [g.id, g.name])]);

    const send = (msg) => guests.forEach((_, link) => link.send(msg));
    function share() {
      const now = Date.now(), who = names();
      p.members = [...who.values()];
      p.waiting = room.held ? [...room.stalls.keys()].map((id) => who.get(id)).filter(Boolean) : [];
      p.paused = room.paused;
      send({
        t: 'state', time: room.position(now), at: now, running: room.running, paused: room.paused,
        members: p.members, waiting: p.waiting, page: p.page,
      });
      aim();
      render();
    }
    function say(entry) { log(entry); send({ t: 'log', entry }); render(); }
    function act(id, kind, time) {
      const wasPaused = room.paused;
      if (!room.act(kind, time, Date.now())) return;
      const who = names().get(id);
      if (kind === 'seek') say({ note: `${who} skipped to ${clockText(time)}` });
      else if (room.paused !== wasPaused) say({ note: `${who} ${verbs[kind]}` });
      share();
    }
    const net = WP.net.host({
      onCode: (code) => { p.code = code; p.phase = 'on'; notice = ''; share(); },
      onError: (text) => { notice = text; render(); },
      onOpen: () => {},
      onMessage: (link, msg) => {
        const guest = guests.get(link);
        if (msg.t === 'ping' && Number.isFinite(msg.c)) return link.send({ t: 'pong', c: msg.c, h: Date.now() });
        if (msg.t === 'hello' && !guest) {
          const g = { id: 'g' + nextId++, name: uniqueName(cleanText(msg.name, NAME_MAX) || 'Friend', [...names().values()]) };
          guests.set(link, g);
          link.send({ t: 'welcome', name: g.name });
          say({ note: `${g.name} joined` });
          return share();
        }
        if (!guest) return;
        if (msg.t === 'action') act(guest.id, msg.kind, msg.time);
        if (msg.t === 'stalled' && room.stall(guest.id, msg.on === true, Date.now())) share();
        if (msg.t === 'chat') {
          const text = cleanText(msg.text, CHAT_MAX);
          if (text) say({ from: guest.name, text });
        }
      },
      onClose: (link) => {
        const g = guests.get(link);
        if (!g || party !== p) return;
        guests.delete(link);
        room.remove(g.id, Date.now());
        say({ note: `${g.name} left` });
        share();
      },
    });
    const ticker = setInterval(() => {
      const who = names();
      for (const id of room.expire(Date.now())) say({ note: `Carrying on without waiting for ${who.get(id)}` });
      share();
    }, 3000);

    const p = party = Object.assign(base(name, tabId, true), {
      act: (kind, time) => act('host', kind, time),
      chat: (text) => say({ from: p.name, text }),
      setStalled: (on) => { if (room.stall('host', on, Date.now())) share(); },
      target: () => { const now = Date.now(); return { time: room.position(now), at: now, running: room.running, held: room.held }; },
      // A different video resets the party. The same one reloading catches up instead.
      videoLoaded: (video) => {
        const same = duration !== null && (video.duration === duration || Math.abs(video.duration - duration) < 1);
        if (!same) {
          room.load(video.time, duration === null ? video.paused : true, Date.now());
          if (duration !== null) say({ note: `${p.name} opened a different video` });
          duration = video.duration;
        }
        room.stall('host', false, Date.now());
        p.page = latest;
        share();
      },
      pageChanged: (page) => {
        if (page?.url === p.page?.url && page?.title === p.page?.title) return;
        p.page = page;
        share();
      },
      stop: () => {
        clearInterval(ticker);
        send({ t: 'bye' });
        setTimeout(() => net.stop(), 300); // let the goodbye arrive
      },
    });
    render();
  }

  // ---- Guest ----
  function joinParty(name, code, tabId) {
    if (party) return;
    if (!code) { notice = 'That code doesn’t look right. It should be 8 letters and numbers.'; return render(); }
    notice = '';
    let link = null, clock = new Clock(), state = null, stalled = false;
    const send = (msg) => link?.send(msg);

    const p = party = Object.assign(base(name, tabId, false), {
      code,
      act: (kind, time) => send({ t: 'action', kind, time }),
      chat: (text) => send({ t: 'chat', text }),
      setStalled: (on) => { if (on !== stalled) { stalled = on; send({ t: 'stalled', on }); } },
      target: () => state && { time: state.time, at: state.at - clock.offset, running: state.running, held: !state.running && !state.paused },
      videoLoaded: () => { p.setStalled(false); aim(); },
      stop: () => { clearInterval(pinger); link?.close(); },
    });

    function onMessage(from, msg) {
      if (party !== p || (link && from !== link)) return;
      if (msg.t === 'pong') { clock.sample(msg.c, msg.h, Date.now()); aim(); }
      if (msg.t === 'welcome') p.name = cleanText(msg.name, NAME_MAX + 4);
      if (msg.t === 'bye') return leave('The host ended the party.');
      if (msg.t === 'state' && Number.isFinite(msg.time) && Number.isFinite(msg.at)) {
        state = msg;
        const list = (x) => (Array.isArray(x) ? x.slice(0, 20).map((n) => cleanText(n, NAME_MAX + 4)) : []);
        p.members = list(msg.members);
        p.waiting = list(msg.waiting);
        p.paused = msg.paused === true;
        p.page = cleanPage(msg.page);
        aim();
      }
      if (msg.t === 'log' && msg.entry) {
        const { from: who, text, note } = msg.entry;
        log(note ? { note: cleanText(note, 200) } : { from: cleanText(who, NAME_MAX + 4), text: cleanText(text, CHAT_MAX) });
      }
      render();
    }
    const ping = () => send({ t: 'ping', c: Date.now() });
    const pinger = setInterval(ping, 2000);

    async function connect(triesLeft) {
      try {
        const fresh = await WP.net.join(code, { onMessage, onClose: lost });
        if (party !== p) return fresh.close();
        link = fresh;
        clock = new Clock();
        p.phase = 'on';
        notice = '';
        ping();
        send({ t: 'hello', name: p.name });
        if (stalled) send({ t: 'stalled', on: true });
        render();
      } catch (e) {
        if (party !== p) return;
        if (triesLeft > 0) setTimeout(() => { if (party === p) connect(triesLeft - 1); }, 2000);
        else leave(e.message);
      }
    }
    function lost(old) {
      if (party !== p || old !== link) return;
      link = null;
      p.phase = 'connecting';
      notice = 'Connection lost. Reconnecting…';
      render();
      connect(4);
    }
    render();
    connect(0);
  }
})();
