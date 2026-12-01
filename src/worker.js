// Rune Sketch 3D — Cloudflare Worker
// Serves the game from ./public and provides two small APIs:
//   POST /api/forge        → streams the Spell Forge AI's answer from Claude (needs the ANTHROPIC_API_KEY secret)
//   GET  /api/room/<name>  → WebSocket for a multiplayer arena (one Durable Object per arena name)
//   GET  /api/health       → tells the page which features are switched on

const MAX_PROMPT = 16000;          // characters
const MAX_IMAGE = 600000;          // base64 characters (~450 KB)
const PER_IP_PER_MINUTE = 20;      // spell requests per visitor per minute
const MAX_PLAYERS_PER_ARENA = 24;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return Response.json({ ai: !!env.ANTHROPIC_API_KEY, multiplayer: true }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/api/forge') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      return forge(request, env, ctx);
    }
    const room = url.pathname.match(/^\/api\/room\/([a-z0-9-]{1,40})$/);
    if (room) {
      const id = env.ROOMS.idFromName(room[1]);
      return env.ROOMS.get(id).fetch(request);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  }
};

// ---------------------------------------------------------------------------------------------
// Spell Forge AI: forwards the drawing + prompt to Claude and streams back plain text
// ---------------------------------------------------------------------------------------------
const hits = new Map(); // best-effort per-visitor rate limit (per Worker instance)
function limited(ip) {
  const now = Date.now(), h = hits.get(ip) || { n: 0, reset: now + 60000 };
  if (now > h.reset) { h.n = 0; h.reset = now + 60000; }
  h.n++; hits.set(ip, h);
  if (hits.size > 5000) hits.clear();
  return h.n > PER_IP_PER_MINUTE;
}

async function forge(request, env, ctx) {
  if (!env.ANTHROPIC_API_KEY) return new Response('AI not configured', { status: 503 });
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (limited(ip)) return new Response('Slow down', { status: 429 });

  let body;
  try { body = await request.json(); } catch (e) { return new Response('Bad JSON', { status: 400 }); }
  const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, MAX_PROMPT) : '';
  const image = typeof body.image === 'string' && body.image.length <= MAX_IMAGE && /^[A-Za-z0-9+/=]+$/.test(body.image) ? body.image : null;
  if (!prompt) return new Response('Missing prompt', { status: 400 });
  const model = body.tier === 'default' ? (env.MODEL_SMART || 'claude-sonnet-5-5') : (env.MODEL_QUICK || 'claude-haiku-5-5');

  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } });
  content.push({ type: 'text', text: prompt });

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1800, stream: true, messages: [{ role: 'user', content }] })
  });
  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '');
    console.log('Anthropic error', upstream.status, detail.slice(0, 500));
    return new Response('AI error', { status: upstream.status === 429 ? 429 : 502 });
  }

  // Turn Anthropic's server-sent events into a plain stream of text so the page can read it as it arrives
  const { readable, writable } = new TransformStream();
  ctx.waitUntil(pipeText(upstream.body, writable));
  return new Response(readable, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}

export async function pipeText(sse, writable) {
  const w = writable.getWriter(), enc = new TextEncoder(), dec = new TextDecoder(), reader = sse.getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const ev = JSON.parse(data);
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') await w.write(enc.encode(ev.delta.text));
        } catch (e) { /* ignore keep-alives and partial lines */ }
      }
    }
  } catch (e) {
    console.log('stream error', String(e));
  } finally {
    try { await w.close(); } catch (e) {}
  }
}

// ---------------------------------------------------------------------------------------------
// Multiplayer arena: relays spell casts and keeps everyone's position/HP ("presence") in sync
// ---------------------------------------------------------------------------------------------
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.sessions = new Map(); // WebSocket -> { id, presence }
    this.timer = null;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (this.sessions.size >= MAX_PLAYERS_PER_ARENA) return new Response('Arena full', { status: 503 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.accept(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  accept(server) {
    server.accept();
    const s = { id: crypto.randomUUID(), presence: null };
    this.sessions.set(server, s);
    server.addEventListener('message', ev => this.onMessage(server, s, ev.data));
    const bye = () => { if (this.sessions.delete(server)) this.schedulePeers(); };
    server.addEventListener('close', bye);
    server.addEventListener('error', bye);
    this.schedulePeers();
  }

  onMessage(ws, s, data) {
    if (typeof data !== 'string' || data.length > 65536) return;
    let m; try { m = JSON.parse(data); } catch (e) { return; }
    if (m.t === 'presence' && m.p && typeof m.p === 'object') {
      s.presence = m.p;
      this.schedulePeers();
    } else if (m.t === 'emit' && typeof m.topic === 'string' && m.topic.length <= 32) {
      const out = JSON.stringify({ t: 'event', topic: m.topic, data: m.data, from: s.id });
      for (const w of this.sessions.keys()) if (w !== ws) { try { w.send(out); } catch (e) {} }
    }
  }

  // presence changes many times a second; send everyone a combined list at most 10 times a second
  schedulePeers() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.broadcastPeers(); }, 100);
  }

  broadcastPeers() {
    const base = [...this.sessions.values()].filter(s => s.presence).map(s => ({ id: s.id, presence: s.presence }));
    for (const [w, me] of this.sessions) {
      const list = base.map(p => (p.id === me.id ? { ...p, you: true } : p));
      try { w.send(JSON.stringify({ t: 'peers', list })); } catch (e) {}
    }
  }
}
