# Rune Sketch 3D: your own website

This folder is the whole game as a Cloudflare Workers project. Deploying it gives you a free address like
`https://rune-sketch.YOUR-NAME.workers.dev` that you and your friends can open in any browser, no Claude account needed.

```
public/index.html   the game
public/shim.js      connects the game to the website's AI and multiplayer
src/worker.js       the server: serves the game, runs the arenas, talks to the AI
wrangler.toml       Cloudflare settings (name, AI models)
```

## 1. Deploy (first time, about 10 minutes)

1. Install **Node.js** (the LTS version) from https://nodejs.org
2. Make a free Cloudflare account at https://dash.cloudflare.com/sign-up
3. Open a terminal in this folder and run:

   ```
   npm install
   npx wrangler login
   npx wrangler deploy
   ```

   `wrangler login` opens your browser to approve access. The first deploy may ask you to pick your
   workers.dev subdomain. When it finishes it prints your website address. Send that link to your friends.

Multiplayer works straight away: everyone who opens the site and types the same arena name fights together.

## 2. Turn on the Spell Forge AI (optional)

Without this step the game still works: spells come from the built-in generator instead of the AI.
To let Claude read drawings and invent attacks:

1. Get an API key from https://console.anthropic.com (this needs an account with billing set up).
2. In this folder run the command below and paste the key when asked. It is stored safely by Cloudflare, never in the code:

   ```
   npx wrangler secret put ANTHROPIC_API_KEY
   ```

3. In the Anthropic console, **set a monthly spending limit**. Anyone with your link can cast spells, and each
   spell is one AI request. The server limits each visitor to 20 spells a minute, but a spending limit is the real safety net.

The models are set in `wrangler.toml` (`MODEL_QUICK` for normal drawings, `MODEL_SMART` for Legendary ones).
Change them there if Anthropic releases newer ones, then deploy again.

## Admin console

Open it from the **Admin console** link on the start screen, or press the **`** key (top-left of the keyboard) in game.
It needs a password, which you set as a secret in Cloudflare so it never appears in the public code:

1. Cloudflare dashboard → **Workers & Pages** → **rune-sketch** → **Settings** → **Variables and Secrets** → **Add**.
2. Type: **Secret**, Variable name: `ADMIN_PASSWORD`, Value: your password. Click **Deploy** / **Save**.

(Or from a terminal: `npx wrangler secret put ADMIN_PASSWORD`.)

What it can do:
- **Me:** set your level (1–25), full heal, God mode (no damage, endless mana), cast Brother Amen's Blessing any time.
  These change your own game only.
- **Monsters (Training):** spawn any monster type, or clear them all.
- **Duel arena:** send an announcement banner to everyone in your arena, or kick a player out.

## 3. Update the game

**Quick way:** replace `public/index.html` with the new version, then run:

```
npx wrangler deploy
```

The new version is live a few seconds later. Keep the line `<script src="/shim.js"></script>` near the
bottom of `index.html`, just above the three.js script. It is what connects the game to your website.

**Automatic way (recommended if you'll update often):**

1. Put this folder in a GitHub repository.
2. In the Cloudflare dashboard go to **Workers & Pages → Create → Import a repository**, pick the repo and deploy.
3. From then on, every change pushed to GitHub goes live automatically. In Claude you can attach the repository
   and ask for changes, and they can be committed straight to it.

## Test locally

```
npx wrangler dev
```

Opens the game at http://localhost:8787 with the AI and multiplayer working on your computer.
Put your key in a file called `.dev.vars` as `ANTHROPIC_API_KEY=...` to test the AI locally (that file is ignored by git).
