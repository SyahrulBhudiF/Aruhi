import { Effect, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { DiscordREST, type Discord, Ix } from "dfx"
import { describeResult, publishAll } from "@cm/core"
import { deleteImage, hostImage } from "@cm/storage"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import { draftOwner, selectionOf } from "../draft.ts"
import { download } from "../download.ts"
import { Background, Env } from "../env.ts"
import { makePublishers } from "../publishers.ts"
import { UPDATE_MESSAGE, say, userId } from "../responses.ts"

/** Reads the draft back from the preview message, so the bot keeps no state. */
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
    const clicker = userId(interaction)
    const owner = draftOwner(interaction.message) ?? clicker
    if (!owner) return say("Could not read the draft owner.")
    if (clicker !== owner) return say("This draft belongs to someone else. Run /post yourself.")
    const loaded = yield* loadAccount(env.CONFIG, owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const account = loaded.success
    const platforms = connectedPlatforms(account)
    if (platforms.length === 0)
      return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")
    // Drafts created before the platform toggles have a plain `publish` button.
    const selection =
      interaction.data.custom_id === "publish"
        ? platforms
        : selectionOf(interaction.data.custom_id)
    const chosen = platforms.filter((p) => selection.includes(p))
    if (chosen.length === 0) return say("Pick at least one platform first.")
    const draft = draftOf(interaction)
    if (!draft) return say("This draft is incomplete. Run /post again.")

    const rest = yield* DiscordREST
    const background = yield* Background
    const context = yield* Effect.context<HttpClient.HttpClient>()
    const edit = (content: string) =>
      rest
        .updateOriginalWebhookMessage(env.DISCORD_APPLICATION_ID, interaction.token, {
          payload: { content, embeds: [], components: [] },
        })
        .pipe(
          Effect.tapError((e) => Effect.logError("Could not update the draft message", e)),
          Effect.ignore,
        )

    background.run(
      Effect.gen(function* () {
        const file = yield* download(draft.imageUrl)
        const hosted = yield* hostImage(env, file.bytes, file.contentType)
        const publishers = (yield* makePublishers(account, {
          linkedin: env.LINKEDIN_API_VERSION,
          instagram: env.INSTAGRAM_API_VERSION,
        })).filter((p) => chosen.includes(p.platform))
        // Delete the R2 copy once both platforms have fetched it, success or failure.
        const results = yield* publishAll(publishers, { text: draft.text, image: hosted.image }).pipe(
          Effect.ensuring(deleteImage(env, hosted.key).pipe(Effect.ignore)),
        )
        yield* edit(describeResult(publishers, results))
      }).pipe(
        Effect.catchTags({
          DownloadError: (e) => edit(`❌ ${e.message}`),
          ImageError: (e) => edit(`❌ ${e.message}`),
        }),
        Effect.catchCause((cause) =>
          Effect.logError("Publish failed", cause).pipe(
            Effect.andThen(edit("❌ Unexpected error while publishing.")),
          ),
        ),
        Effect.provideContext(context),
        Effect.asVoid,
      ),
    )

    // Replacing the buttons right away also stops a second click from posting twice.
    return {
      type: UPDATE_MESSAGE,
      data: { content: "⏳ Publishing…", embeds: [], components: [] },
    } as const
  }),
)
