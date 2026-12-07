# Aruhi

A Discord bot for publishing a caption with up to four images, a LinkedIn link preview, or text only to a LinkedIn personal profile, an Instagram professional account, or both.

Connect your accounts with `/account connect`, then run `/post text:<caption>`. Add up to four images with `image`..`image4`, or add `link` for a LinkedIn link preview; with neither, the draft is text only. The private preview keeps a separate caption for each connected platform. Click **Edit** to change either caption or replace the images, **Alt text** to edit each image's description, or **Link** to change the link card; use the ✅/⬜ toggles to pick where it goes, then click **Publish**. Discord shows a separate result per platform. Only the person who created the draft can edit, toggle, or publish it, and the draft expires after 24 hours.

## Commands

| Command                                                                           | What it does                                             |
| --------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `/post text:<caption> [image] [image2..4] [link] [link_title] [link_description]` | Create a private draft with images, a link, or text only |
| `/account connect platform:<LinkedIn\|Instagram> token:<token>`                   | Store an encrypted token for the calling Discord user    |
| `/account show`                                                                   | Show which platforms are connected, with masked tokens   |
| `/account test`                                                                   | Verify the stored tokens against LinkedIn and Instagram  |
| `/account disconnect platform:<…>`                                                | Remove a stored token                                    |
| `/help`                                                                           | Show commands and draft controls                         |

**Draft controls.** **Edit** opens a modal with one caption field per available platform (prefilled with the `/post` text) and a file-upload field that replaces the images. **Alt text** opens a modal with one field per image. **Link** opens a modal with the URL, title, and description for a LinkedIn link card; clearing the URL removes it. **Publish** posts to the platforms marked ✅; **Cancel** closes the draft. If one platform fails, the result keeps the preview and shows **Retry failed**, which retries only that platform; network failures are not retried automatically because the post may have reached the provider. Captions can be up to 2,200 characters and alt text up to 300 per image. A post can have up to four images, each up to 8 MB (JPEG, PNG or WebP), or one link, but not both. Text-only and link drafts go to LinkedIn only because Instagram requires at least one image. Leaving the upload empty keeps the current images; replacing images clears their alt text.

## Architecture

A [single Cloudflare Worker](apps/bot/src/worker.ts) verifies Discord's signed HTTP interactions and dispatches them with dfx and Effect. There is no persistent Discord gateway connection.

- **Request boundary.** The Worker checks the Ed25519 signature, rejects timestamps older than five minutes, caps the body at 1 MiB, and reads it with a two-second timeout. Invalid signatures get 401; everything else gets 400.
- [DraftState](apps/bot/src/draft-state.ts) is a Durable Object per Discord message. It claims Publish or Cancel atomically so a double click cannot post twice, stores per-platform outcomes, allows only definitive failures to be retried, and clears itself after 24 hours. The preview message itself carries the image URLs, one caption per platform, each image's alt text, and any link card in embeds (captions first, then one embed per image); the Durable Object only stores publish state.
- [AccountStore](apps/bot/src/account-store.ts) is a Durable Object per Discord user. It stores AES-GCM-encrypted credentials in transactional storage, binds the ciphertext to the object ID, and uses revision compare-and-swap so concurrent updates cannot overwrite each other. Workers KV is read-only migration input for older accounts.
- [`packages/core`](packages/core) defines the platform-agnostic publishing contract: `Post` (caption, images each with optional alt text, and an optional link preview), `Account`, `PublisherService`, `PublishError`, and `publishAll`. LinkedIn uses `media` for one image, `multiImage` for several, `article` for a link, and omits `content` for text-only posts; Instagram uses a single media container or a carousel and requires an image. [`packages/linkedin`](packages/linkedin) and [`packages/instagram`](packages/instagram) implement the service and report outcomes independently.
- [`packages/storage`](packages/storage) prepares images and owns R2 I/O. Only drafts that include Instagram get temporary public R2 URLs (one per image), because Instagram fetches images by URL; the objects are deleted after publishing, and a one-day lifecycle rule catches leftovers.
- [`apps/bot/src/download.ts`](apps/bot/src/download.ts) accepts only Discord CDN attachment URLs, follows Discord's own redirects, and re-checks the final hostname before reading the bytes.

### Repository layout

```
apps/bot              Worker, Discord commands, Durable Objects, Alchemy stack
packages/core         Platform-agnostic contracts and publishAll
packages/linkedin     LinkedIn publisher (official REST API)
packages/instagram    Instagram publisher (Unified Login, graph.facebook.com)
packages/storage      Image preparation and R2
.agents/skills        Deploy and extension runbooks
```

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm lint
pnpm format
```

`pnpm format:check` verifies formatting without writing. `pnpm plan` previews what `pnpm deploy` would change. `pnpm dev` runs the Worker locally with hot reload against the `dev_$USER` stage (its resources are still created in your Cloudflare account).

## Set up

### 1. Discord

1. Create an application at https://discord.com/developers/applications → **New Application**.
2. Copy `apps/bot/.env.example` to `apps/bot/.env`; it is where the Discord values and the encryption key go.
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

The stack creates the `content-bot` Worker, the `content-images` R2 bucket with public `r2.dev` access, and two SQLite-backed Durable Object namespaces. `DraftState` coordinates actions per message. `AccountStore` stores encrypted tokens per Discord user in the Durable Object's transactional storage; it does not use D1. Only posts selected for Instagram put temporary JPEGs in R2. The Worker removes them after publishing, including on failure; a one-day bucket lifecycle rule removes leftovers. The `content-bot-config` KV binding is read-only migration input for older accounts. Existing KV copies aren't automatically deleted. Verify migration with `/account test` and rotate the old provider tokens before separately retiring the legacy KV data.
The deploy prints the Worker URL — `https://bot.ryuko.my.id` for this stack (the apex `ryuko.my.id` already has its own DNS records, so the bot uses a subdomain).

Paste the URL into Discord → **General Information → Interactions Endpoint URL** and save.
Discord sends a PING, and the Worker answers it.

Smoke-test the boundary after deploying:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://bot.ryuko.my.id/          # 405
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://bot.ryuko.my.id/  # 401
```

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
/account test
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

## Security notes

- Unsigned or stale interactions are rejected before any handler runs; request bodies are size- and time-bounded.
- Account tokens are encrypted with AES-GCM in a per-user Durable Object and never displayed back in Discord.
- Only the draft owner can toggle, edit, or publish. The Durable Object claim decides publishing, not the presence of buttons.
- Downloads are restricted to Discord CDN hosts; redirects are followed only to those hosts, and every image is type- and size-limited before conversion.
- Link previews accept only absolute http(s) URLs without embedded credentials; the bot never fetches the linked page.
- Provider failures become safe messages; tokens, signed URLs, and provider payloads are not echoed to Discord.

## License

MIT — see [LICENSE](LICENSE).
