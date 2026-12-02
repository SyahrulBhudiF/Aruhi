# Content bot

Post to LinkedIn and Instagram from Discord.

1. Run `/post text:<caption> image:<file>` in Discord.
2. The bot shows a preview with a ✅/⬜ button per connected platform, plus **Publish** and **Cancel**.
3. Toggle the platforms you want, then **Publish**; it replies with one result line per selected platform.

Each Discord user connects their own accounts with `/account connect`, so one bot can serve several people
without sharing tokens. Drafts are private, expire after 24 hours, and only their owner can change them.

It runs as one Cloudflare Worker on the free plan, using Discord's HTTP interactions (no always-on bot process).
Deployment is [Alchemy](https://v2.alchemy.run): `apps/bot/alchemy.run.ts` is the whole stack — the Worker, its
bindings, the R2 bucket, and the Durable Objects that coordinate drafts and store encrypted account tokens.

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

Set `ACCOUNT_ENCRYPTION_KEY` to a base64-encoded 32-byte random key, generated once with `openssl rand -base64 32` in a trusted environment. Save it in a secure secret manager and inject it on every deploy. Replacing or losing this key makes previously stored credentials unreadable; do not generate a new key on each deploy.

Then deploy:

```sh
pnpm plan     # preview the changes
pnpm deploy
```

The stack creates the `content-bot` Worker, the `content-images` R2 bucket with public `r2.dev` access, and two SQLite-backed Durable Object namespaces. `DraftState` coordinates actions per message. `AccountStore` stores encrypted tokens per Discord user using Drizzle and the Durable Object's SQLite database; it does not use D1. Only posts selected for Instagram put a temporary JPEG in R2. The Worker removes it after publishing, including on failure; a one-day bucket lifecycle rule removes leftovers. The `content-bot-config` KV binding is read-only migration input for older accounts. Existing KV copies aren't automatically deleted. Verify migration with `/account test` and rotate the old provider tokens before separately retiring the legacy KV data.
The deploy prints the Worker URL — `https://bot.ryuko.my.id` for this stack (the apex `ryuko.my.id` already has
its own DNS records, so the bot uses a subdomain).

Paste the URL into Discord → **General Information → Interactions Endpoint URL** and save.
Discord sends a PING, and the Worker answers it.

Secrets come from `apps/bot/.env` and are bound on every deploy — there is no `wrangler secret put` step.
Deploys use the `prod` stage, so the state is the same whichever machine runs them.
See the [deploy skill](.agents/skills/deploying-aruhi/SKILL.md) for the release and smoke-check procedure.
`patches/` carries one fix: Alchemy stamps Worker ownership tags, and this account's API token cannot write tags
(Cloudflare answers with a 500), so the patch makes Alchemy skip them. Remove it if the token gains Workers Admin.
To delete everything the stack created: `pnpm --filter @cm/bot destroy`.

### 3. Connect accounts (in Discord)

Each person connects their own accounts. Discord processes the command input even though the reply is private. Use a token scoped to posting, submit it only in the command's token field, and don't paste it into a message. The Worker stores it encrypted under the Discord user ID and never displays it back.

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

1. Use an Instagram **Business or Creator** account and make it **public** (Instagram → Settings → Account privacy). Meta only issues tokens for public professional accounts.
2. Create a **business portfolio** at https://business.facebook.com and add the Instagram account: **Settings → Accounts → Instagram accounts → Add**. The portfolio is free; business verification is only needed for Advanced Access, not for your own account.
3. Create a **Business** app at https://developers.facebook.com/apps with the use case **Manage messaging & content on Instagram**, and connect the business portfolio when asked. Meta now forces **Unified Login** for new apps — the old “API setup with Instagram login” option no longer exists.
4. In **Use cases → Manage messaging & content on Instagram → Customize → API setup with Unified login**:
   - Click **Create new configuration** (system-user access token).
   - Assets: the **Instagram account** (the ad account is optional).
   - Permissions: `instagram_basic` + `instagram_content_publish` (`instagram_manage_comments` / `instagram_manage_messages` optional).
   - Set the **redirect URL** (any HTTPS URL you control, e.g. `https://bot.ryuko.my.id`) and save.
5. Add the account as an **Instagram Tester**:
   - **App roles → Roles → Add People**, select **Tester** and **Instagram Tester**.
   - Search the Instagram username, pick the account from the dropdown, and add it.
   - Accept the invite **in a browser** at instagram.com (the mobile app does not show it): **Settings → Website permissions → Apps and websites → Tester invites**. The dashboard status turns **Active**.
6. In **API setup with Unified login → 2. Generate access tokens**, click **Generate token** next to the account, log in, pick the business portfolio and the Instagram account (skip the ad account), and copy the token — it is shown only once.
7. Run `/account connect platform:Instagram token:<token>` and check it with `/account test`.

The bot calls `graph.facebook.com`, resolves the account shared with the token via `/me/assigned_instagram_accounts`, and publishes there. Instagram allows 100 API posts per 24 hours.

### 4. Where to use it

- **In a server** — invite the bot with the link in step 1.6. The commands are registered globally, so they work in any server the bot is invited to.
- **In DMs** — open the Discord Developer Portal → **Installation**, enable **User Install** under Installation Contexts, and set the Install Link to **Discord Provided Link**. Install the app to your account from that link; `/post` and `/account` then work in a DM with the bot.
- **Hosting** — none. The bot is a Cloudflare Worker; there is no server to keep online.

### 5. Token expiry and renewal

The bot stores the token you connect and does not refresh it on its own. `/account test` checks both tokens against the live APIs at any time.

**LinkedIn** — the developer-portal token lasts **60 days**, and personal apps cannot refresh it. When `/account test` reports a LinkedIn auth error, generate a new token at https://www.linkedin.com/developers/tools/oauth/token-generator (same app, scopes `openid profile w_member_social`) and run:

```
/account connect platform:LinkedIn token:<new token>
```

**Instagram** — a Unified Login system-user token uses the expiry chosen in the configuration; the default **Never** does not expire. If it stops working (for example after removing the app from the business portfolio, moving the Instagram account, or changing permissions), generate a new token under **API setup with Unified login → Generate access tokens** and run:

```
/account connect platform:Instagram token:<new token>
```

`/account connect` replaces the saved token for that platform, so there is no need to disconnect first. If a token may have leaked, run `/account disconnect platform:<platform>`, revoke the app's access on the platform, and connect a new token.

## Tested against the real services

The Discord flow was tested locally with signed fake interactions and a fake Discord API. The first real post
published to LinkedIn and Instagram through their official APIs, and the stack is deployed at
`https://bot.ryuko.my.id`. The LinkedIn and Instagram calls are also covered by unit tests with fake responses.
APIs change, so expect small fixes over time.

## License

MIT — see [LICENSE](LICENSE).
