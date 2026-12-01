// Rune Sketch 3D — website adapter.
// On claude.ai the game gets its AI and multiplayer from window.claude. On your own website this file
// provides the same window.claude.use('sample') and window.claude.use('room') using the Worker's APIs.
(function () {
  if (window.claude && typeof window.claude.use === 'function') return; // running inside claude.ai: use the real thing

  // ---------------- Spell Forge AI (POST /api/forge, streamed text) ----------------
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }
  async function sample(input, opts) {
    opts = opts || {};
    const prompt = typeof input === 'string' ? input : (Array.isArray(input) ? input.map(m => m && m.content).join('\n') : '');
    if (/single word OK/.test(prompt)) return { text: 'OK', truncated: false }; // the game's warm-up call: no need to spend an AI request
    let image = null;
    if (opts.images && opts.images[0]) { try { image = await blobToBase64(opts.images[0]); } catch (e) { image = null; } }
    let res;
    try {
      res = await fetch('/api/forge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt, image, tier: opts.modelTier || 'quick' }), signal: opts.signal });
    } catch (e) { throw { code: 'network', message: String(e) }; }
    if (res.status === 503 || res.status === 404) throw { code: 'not_granted', message: 'AI is not configured on this site' };
    if (res.status === 429) throw { code: 'rate_limited', message: 'Too many spells, slow down' };
    if (!res.ok || !res.body) throw { code: 'error', message: 'HTTP ' + res.status };
    const reader = res.body.getReader(), dec = new TextDecoder();
    let text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const delta = dec.decode(value, { stream: true });
      text += delta;
      if (opts.onText) { try { opts.onText({ text, delta }); } catch (e) {} }
    }
    return { text, truncated: false };
  }
  sample.limits = async () => ({ images: true });

  // ---------------- Multiplayer arenas (WebSocket /api/room/<name>) ----------------
  function join(name) {
    const handlers = {};
    let peersCb = null, myPresence = null, ws = null, open = false, closed = false;
    const queue = [];
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/room/' + encodeURIComponent(String(name).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40) || 'main');
    const send = m => { const s = JSON.stringify(m); if (open) { try { ws.send(s); } catch (e) {} } else if (m.t === 'emit' && queue.length < 20) queue.push(s); };
    function connect() {
      if (closed) return;
      try { ws = new WebSocket(url); } catch (e) { setTimeout(connect, 3000); return; }
      ws.onopen = () => { open = true; if (myPresence) ws.send(JSON.stringify({ t: 'presence', p: myPresence })); queue.splice(0).forEach(s => ws.send(s)); };
      ws.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch (_) { return; }
        if (m.t === 'event' && m.topic === 'kicked') closed = true; // don't auto-reconnect after being removed
        if (m.t === 'event' && handlers[m.topic]) { try { handlers[m.topic](m.data); } catch (err) { console.error(err); } }
        else if (m.t === 'peers' && peersCb) { try { peersCb(m.list); } catch (err) { console.error(err); } }
      };
      ws.onclose = () => { open = false; if (!closed) setTimeout(connect, 1500); };
      ws.onerror = () => {};
    }
    connect();
    return Promise.resolve({
      emit(topic, data) { send({ t: 'emit', topic, data }); },
      on(topic, fn) { handlers[topic] = fn; },
      // the game also tucks its last spell into presence as a backup; over a WebSocket that is not needed, so keep presence small
      presence(p) { const q = Object.assign({}, p); delete q.cast; myPresence = q; send({ t: 'presence', p: q }); },
      onPeers(fn) { peersCb = fn; },
      admin(token, action, data) { if (open) { try { ws.send(JSON.stringify(Object.assign({}, data || {}, { t: 'admin', token, action }))); } catch (e) {} } },
      leave() { closed = true; try { ws && ws.close(); } catch (e) {} }
    });
  }
  const room = { join, emit() {}, on() {}, presence() {}, onPeers() {}, leave() {} };

  // ---------------- window.claude.use(...) ----------------
  const health = fetch('/api/health', { cache: 'no-store' }).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
  window.claude = {
    use(name) {
      if (name === 'sample') return health.then(h => (h.ai ? sample : null));
      if (name === 'room') return health.then(h => (h.multiplayer ? room : null));
      return Promise.resolve(null);
    }
  };
})();
