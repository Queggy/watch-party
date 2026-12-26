// Matchmaking through the free public PeerJS service, then direct connections.
(() => {
  const BROKER = 'wss://0.peerjs.com/peerjs';
  const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
  const PREFIX = 'watchparty-v1-';
  const MAX_FRIENDS = 12;
  const SILENT_MS = 20000;
  const randomId = () => crypto.randomUUID().replaceAll('-', '');

  class Broker {
    constructor(id, { onOpen, onMessage, onTaken, onDown }) {
      this.id = id;
      this.token = randomId();
      this.on = { onOpen, onMessage, onTaken, onDown };
      this.closed = false;
      this.connect();
    }
    connect() {
      const query = new URLSearchParams({ key: 'peerjs', id: this.id, token: this.token, version: '1.5.4' });
      const ws = this.ws = new WebSocket(`${BROKER}?${query}`);
      ws.onmessage = ({ data }) => {
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (msg.type === 'OPEN') this.on.onOpen?.();
        else if (msg.type === 'ID-TAKEN') { this.close(); this.on.onTaken?.(); }
        else this.on.onMessage?.(msg);
      };
      ws.onclose = () => {
        if (this.closed) return;
        this.on.onDown?.();
        this.retry = setTimeout(() => this.connect(), 3000);
      };
      clearInterval(this.beat);
      this.beat = setInterval(() => this.send({ type: 'HEARTBEAT' }), 5000);
    }
    send(msg) {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    }
    close() {
      this.closed = true;
      clearInterval(this.beat);
      clearTimeout(this.retry);
      this.ws.close();
    }
  }

  // One direct connection, carrying JSON messages.
  class Link {
    constructor(pc, channel, { onOpen, onMessage, onClose }) {
      this.pc = pc;
      this.channel = channel;
      this.onClose = onClose;
      this.done = false;
      this.heard = Date.now();
      const opened = () => { this.heard = Date.now(); onOpen?.(this); };
      channel.onmessage = ({ data }) => {
        this.heard = Date.now();
        if (typeof data !== 'string' || data.length > 20000) return;
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (msg && typeof msg === 'object') onMessage(this, msg);
      };
      channel.onclose = () => this.close();
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState)) this.close();
      };
      this.watch = setInterval(() => {
        if (Date.now() - this.heard > SILENT_MS) this.close();
      }, 2000);
      if (channel.readyState === 'open') opened(); else channel.onopen = opened;
    }
    send(msg) {
      if (this.channel.readyState === 'open') this.channel.send(JSON.stringify(msg));
    }
    close() {
      if (this.done) return;
      this.done = true;
      clearInterval(this.watch);
      this.pc.close();
      this.onClose?.(this);
    }
  }

  // The matchmaking service only relays messages in the full PeerJS format.
  const envelope = (sdp, connectionId, extra) => ({ sdp, type: 'data', connectionId, browser: 'chrome', ...extra });

  // Waits until the browser has listed its addresses, so one message is enough.
  async function describe(pc, description) {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2500);
        pc.addEventListener('icegatheringstatechange', () => {
          if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
        });
      });
    }
    return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
  }

  function host({ onCode, onOpen, onMessage, onClose, onError }) {
    let broker, code, stopped = false;
    const pending = new Set();
    const links = new Set();

    async function answer(msg) {
      const { sdp, connectionId } = msg.payload || {};
      if (typeof sdp?.sdp !== 'string' || typeof connectionId !== 'string' || typeof msg.src !== 'string') return;
      if (links.size + pending.size >= MAX_FRIENDS) return;
      const pc = new RTCPeerConnection({ iceServers: ICE });
      pending.add(pc);
      const giveUp = setTimeout(() => { if (pending.delete(pc)) pc.close(); }, 20000);
      pc.ondatachannel = ({ channel }) => {
        if (!pending.delete(pc)) return;
        clearTimeout(giveUp);
        const link = new Link(pc, channel, {
          onOpen, onMessage,
          onClose: (l) => { links.delete(l); onClose(l); },
        });
        links.add(link);
      };
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: sdp.sdp });
        const reply = await describe(pc, await pc.createAnswer());
        broker.send({ type: 'ANSWER', dst: msg.src, payload: envelope(reply, connectionId) });
      } catch {
        clearTimeout(giveUp);
        pending.delete(pc);
        pc.close();
      }
    }
    function open() {
      if (stopped) return;
      code = WP.newCode();
      let opened = false;
      broker = new Broker(PREFIX + code, {
        onOpen: () => { opened = true; onCode(code); },
        onTaken: () => { if (!opened) open(); },
        onDown: () => { if (!opened) onError('Can’t reach the matchmaking service. Retrying…'); },
        onMessage: (msg) => { if (msg.type === 'OFFER') answer(msg); },
      });
    }
    open();
    return {
      stop() {
        stopped = true;
        broker.close();
        pending.forEach((pc) => pc.close());
        [...links].forEach((l) => l.close());
      },
    };
  }

  // Resolves to a Link, or throws an Error with a message fit to show.
  function join(code, { onMessage, onClose }) {
    const dst = PREFIX + code;
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const connectionId = 'dc_' + randomId().slice(0, 12);
    const channel = pc.createDataChannel(connectionId);
    return new Promise((resolve, reject) => {
      let answered = false, settled = false, offered = false, opened = false;
      const finish = (error, link) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        broker.close();
        if (error) { pc.close(); reject(new Error(error)); } else resolve(link);
      };
      const timer = setTimeout(() => finish(
        answered ? 'Found the party, but this network blocks direct connections.'
          : opened ? 'No answer from that party. Check the code and that the host is still there.'
            : 'Can’t reach the matchmaking service.'), 20000);
      const broker = new Broker('wpguest-' + randomId(), {
        onOpen: async () => {
          opened = true;
          if (offered) return;
          offered = true;
          try {
            const offer = await describe(pc, await pc.createOffer());
            broker.send({
              type: 'OFFER', dst,
              payload: envelope(offer, connectionId, { label: connectionId, reliable: true, serialization: 'json' }),
            });
          } catch { finish('Couldn’t start a connection.'); }
        },
        onMessage: async (msg) => {
          if (msg.type === 'EXPIRE') finish('No party with that code.');
          if (msg.type !== 'ANSWER' || msg.src !== dst || answered) return;
          answered = true;
          try { await pc.setRemoteDescription({ type: 'answer', sdp: msg.payload.sdp.sdp }); }
          catch { finish('Couldn’t connect to the party.'); }
        },
      });
      new Link(pc, channel, {
        onMessage,
        onOpen: (link) => { if (settled) link.close(); else finish(null, link); },
        onClose: (link) => {
          if (settled) onClose(link);
          else finish('Found the party, but this network blocks direct connections.');
        },
      });
    });
  }

  WP.net = { host, join };
})();
