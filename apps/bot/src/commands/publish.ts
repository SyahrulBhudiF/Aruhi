import { Effect, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { DiscordREST, type Discord, Ix } from "dfx"
import { describeResult, publishAll } from "@cm/core"
import { hostImage, prepareImage } from "@cm/storage"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import { activeDraft, draftState, inactiveDraft, selectionOf } from "../draft.ts"
import { download } from "../download.ts"
import { Background, Env } from "../env.ts"
import { makePublishers } from "../publishers.ts"
import { NO_MENTIONS, UPDATE_MESSAGE, say } from "../responses.ts"

/** The preview contains the caption and image; the Durable Object only stores publish state. */
const draftOf = (i: Discord.APIMessageComponentInteraction) => {
  const embed = i.message.embeds[0]

  return embed?.description && embed.image?.url
    ? { text: embed.description, imageUrl: embed.image.url }
    : undefined
}

export const publish = Ix.messageComponent(
  (customId) => customId === "publish" || customId.startsWith("publish:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const access = yield* activeDraft(interaction)
    if (!access) return say(inactiveDraft)
    const loaded = yield* loadAccount(env.ACCOUNTS, access.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const account = loaded.success
    const platforms = connectedPlatforms(account)
    if (platforms.length === 0)
      return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")
    // Drafts created before the platform toggles have a plain `publish` button.
    const selection =
      interaction.data.custom_id === "publish" ? platforms : selectionOf(interaction.data.custom_id)
    const chosen = platforms.filter((p) => selection.includes(p))
    if (chosen.length === 0) return say("Pick at least one platform first.")
    const draft = draftOf(interaction)
    if (!draft) return say("This draft is incomplete. Run /post again.")
    const claimed = yield* draftState(env.DRAFTS, access.id, (stub) =>
      stub.claim("publishing", access.expiresAt),
    )
    if (Result.isFailure(claimed))
      return say("Could not confirm the publish request. Try again shortly.")
    if (!claimed.success.claimed)
      return say(
        claimed.success.result ??
          "This draft is already closed or publishing. Check the platform before posting again.",
      )

    const rest = yield* DiscordREST
    const background = yield* Background
    const context = yield* Effect.context<HttpClient.HttpClient>()
    const edit = (content: string) =>
      rest
        .updateOriginalWebhookMessage(env.DISCORD_APPLICATION_ID, interaction.token, {
          payload: { content, embeds: [], components: [], allowed_mentions: NO_MENTIONS },
        })
        .pipe(
          Effect.withTracerEnabled(false),
          Effect.timeout("3 seconds"),
          Effect.catch(() => Effect.logWarning("Could not update the draft message")),
        )

    background.run(
      Effect.gen(function* () {
        const file = yield* download(draft.imageUrl)
        const bytes = yield* prepareImage(env, file)
        const image = chosen.includes("instagram")
          ? yield* hostImage(env, bytes)
          : { bytes, url: undefined }
        const publishers = (yield* makePublishers(account, {
          linkedin: env.LINKEDIN_API_VERSION,
          instagram: env.INSTAGRAM_API_VERSION,
        })).filter((p) => chosen.includes(p.platform))
        const results = yield* publishAll(publishers, { text: draft.text, image })
        return describeResult(publishers, results)
      }).pipe(
        Effect.scoped,
        Effect.timeout("22 seconds"),
        Effect.catchTags({
          DownloadError: (e) => Effect.succeed(`❌ ${e.message}`),
          ImageError: (e) => Effect.succeed(`❌ ${e.message}`),
          TimeoutError: () =>
            Effect.succeed("❌ Publishing timed out. Check each platform before posting again."),
        }),
        Effect.catchCause(() =>
          Effect.logError("Publish failed unexpectedly").pipe(
            Effect.as("❌ Unexpected publish error. Check each platform before posting again."),
          ),
        ),
        Effect.tap((result) =>
          Effect.all(
            [
              draftState(env.DRAFTS, access.id, (stub) => stub.finish(result)).pipe(
                Effect.flatMap((saved) =>
                  Result.isFailure(saved)
                    ? Effect.logWarning("Could not save the draft result")
                    : Effect.void,
                ),
              ),
              edit(result),
            ],
            { concurrency: 2 },
          ),
        ),
        Effect.provideContext(context),
        Effect.asVoid,
      ),
    )

    // The durable claim prevents duplicates; the message update only provides feedback.
    return {
      type: UPDATE_MESSAGE,
      data: { content: "⏳ Publishing…", embeds: [], components: [] },
    } as const
  }),
)
