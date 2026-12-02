# Content bot

Post to LinkedIn and Instagram from Discord.

1. Run `/post text:<caption> image:<file>` in Discord.
2. The bot shows a preview with **Publish** and **Cancel** buttons.
3. **Publish** posts to every platform you connected and replies with one result line per platform.

Each Discord user connects their own accounts with `/account connect`, so one bot can serve several people
without sharing tokens. Only the person who ran `/post` can press **Publish** on that draft.

It runs as one Cloudflare Worker on the free plan, using Discord's HTTP interactions (no always-on bot process).
Deployment is [Alchemy](https://v2.alchemy.run): `apps/bot/alchemy.run.ts` is the whole stack — the Worker, its
bindings, the R2 bucket, and the KV namespace that stores each user's tokens.

```
apps/bot          Worker: Discord handler, slash commands, buttons; alchemy.run.ts is the deployment
packages/core     Post model, Publisher interface, publishAll (one failure never blocks the others)
packages/linkedin LinkedIn REST API publisher (personal profile)
packages/instagram Instagram API publisher
packages/storage  R2 upload + PNG/WebP to JPEG conversion (Instagram needs a public JPEG URL)
```

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
```

`pnpm plan` previews what `pnpm deploy` would change. `pnpm dev` runs the Worker locally with hot reload against the `dev_$USER` stage (its resources are still created in your Cloudflare account).

## Set up

### 1. Discord
1. Create an application at https://discord.com/developers/applications → **New Application**.
2. Copy `apps/bot/.env.example` to `apps/bot/.env`; it is where the three values below go.
3. On **General Information**, copy the **Application ID** and **Public Key** into `.env`.
4. On **Bot**, click **Reset Token** and copy the token into `.env`.
5. Register the slash commands:
   ```sh
   pnpm --filter @cm/bot register
   ```
   It prints `Registered: /account, /post`. Global commands usually appear within a minute, but Discord can take up to an hour. Re-run this after changing a command.
6. Invite the bot (replace `YOUR_APP_ID`):
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=2048`

### 2. Cloudflare (Alchemy)
Authenticate once — OAuth in the browser, or paste an API token:
```sh
pnpm --filter @cm/bot exec alchemy profile edit --add Cloudflare
```
In CI, set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` instead.

Then deploy:
```sh
pnpm plan     # preview the changes
pnpm deploy
```
The stack creates the `content-bot` Worker, the `content-images` R2 bucket with public `r2.dev` access, and the
`content-bot-config` KV namespace that holds each user's tokens. It wires `R2_PUBLIC_URL` to the bucket
automatically. Images stay in the bucket after posting because Instagram fetches them from that URL.
The deploy prints the Worker URL — `https://bot.ryuko.my.id` for this stack (the apex `ryuko.my.id` already has
its own DNS records, so the bot uses a subdomain).

Paste the URL into Discord → **General Information → Interactions Endpoint URL** and save.
Discord sends a PING, and the Worker answers it.

Secrets come from `apps/bot/.env` and are bound on every deploy — there is no `wrangler secret put` step.
Deploys use the `prod` stage, so the state is the same whichever machine runs them.
`patches/` carries one fix: Alchemy stamps Worker ownership tags, and this account's API token cannot write tags
(Cloudflare answers with a 500), so the patch makes Alchemy skip them. Remove it if the token gains Workers Admin.
To delete everything the stack created: `pnpm --filter @cm/bot destroy`.

### 3. Connect accounts (in Discord)
Each person connects their own accounts. The reply is private, and the token is stored under their Discord user ID
in the KV namespace — never in the repository.

```
/account connect platform:LinkedIn token:<access token>
/account connect platform:Instagram token:<access token>
/account show
/account disconnect platform:Instagram
```

`/post` then publishes only to the platforms that user connected.

**LinkedIn (personal profile)**
1. Create the app at https://www.linkedin.com/developers/apps → **Create app**.
   - **LinkedIn Page**: every app must be owned by a Page you administer (create one free at https://www.linkedin.com/company/setup/new). The Page only owns the app — posts still go to your personal profile, not the Page.
   - Fill **Privacy policy URL** (any `https://` URL) and **App logo**, then **Create app**.
2. On the **Products** tab, request both products and wait until they show **Added**:
   - **Share on LinkedIn** → grants `w_member_social` (posting)
   - **Sign In with LinkedIn using OpenID Connect** → grants `openid profile` (resolving your member ID)
3. Open the token generator: https://www.linkedin.com/developers/tools/oauth/token-generator
   - Select the app and the **Member authorization code (3-legged)** flow
   - Select the scopes `openid`, `profile`, `w_member_social`
   - **Request access token** → **Allow** → copy the token (`AQX...`)
   - The tool adds `https://www.linkedin.com/developers/tools/oauth/redirect` to the app's redirect URLs automatically
4. In Discord, run `/account connect platform:LinkedIn token:<token>` and check it with `/account show`.

The token lasts **60 days**. Personal apps cannot refresh it, so generate a new one and reconnect.
`LINKEDIN_API_VERSION` defaults to `202611` (`YYYYMM`) and must be a version LinkedIn still supports; update it about once a year.

**Instagram (Business or Creator)**
1. Use an Instagram **Business or Creator** account.
2. Create a **Business** app at https://developers.facebook.com/apps and add the use case **Manage messaging & content on Instagram**. Meta now forces **Unified Login** for new apps, so the app must be owned by a **business portfolio** (create one if prompted).
3. In **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**, create a configuration with a **system-user access token**, the **Instagram account** asset, and the permissions `instagram_basic` + `instagram_content_publish` (add `instagram_manage_comments` / `instagram_manage_messages` if you want them). Set a redirect URL (any HTTPS URL you control) and save.
4. Under **Generate access tokens**, add your Instagram account as an **Instagram Tester**, accept the invite in Instagram (Settings → Website permissions → Apps and websites → Tester invites), then **Generate token** and copy the system-user token.
5. Run `/account connect platform:Instagram token:<token>`.

The bot calls `graph.facebook.com`, finds the Instagram account shared with the token, and publishes there. Instagram allows 100 API posts per 24 hours.

## Not verified against the real services

Tested locally with signed fake Discord interactions and a fake Discord API; the Alchemy stack has been planned
and applied, but no real LinkedIn or Instagram post has been made. The LinkedIn and Instagram calls are written
from their docs and covered by unit tests with fake responses. Expect small fixes on the first real post.
