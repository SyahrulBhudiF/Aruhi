import { Effect, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { DiscordREST, type Discord, Ix } from "dfx"
import { describeResult, publishAll, type Post, type Publisher } from "@cm/core"
import { hostImage, prepareImage } from "@cm/storage"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  availablePlatforms,
  draftState,
  inactiveDraft,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { download } from "../download.ts"
import { Background, Env } from "../env.ts"
import { makePublishers } from "../publishers.ts"
import { NO_MENTIONS, UPDATE_MESSAGE, say } from "../responses.ts"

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
    const draft = readDraft(interaction.message.embeds, platforms)
    if (!draft) return say("This draft is incomplete. Run /post again.")
    // Instagram needs an image; text-only and link drafts can only target LinkedIn.
    const available = availablePlatforms(platforms, draft.images.length)
    if (available.length === 0)
      return say(
        "This draft has no images, so it can only go to LinkedIn. Connect LinkedIn or run /post again.",
      )
    // Drafts created before the platform toggles have a plain `publish` button.
    const selection =
      interaction.data.custom_id === "publish" ? available : selectionOf(interaction.data.custom_id)
    const chosen = available.filter((p) => selection.includes(p))
    if (chosen.length === 0) return say("Pick at least one platform first.")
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
        const prepared = yield* Effect.forEach(
          draft.images,
          (image) =>
            download(image.url).pipe(
              Effect.flatMap((bytes) => prepareImage(env, bytes)),
              Effect.map((bytes) => ({ bytes, altText: image.altText })),
            ),
          { concurrency: 4 },
        )
        const images = chosen.includes("instagram")
          ? yield* Effect.forEach(
              prepared,
              (image) =>
                hostImage(env, image.bytes).pipe(
                  Effect.map((hosted) => ({
                    ...hosted,
                    ...(image.altText ? { altText: image.altText } : {}),
                  })),
                ),
              { concurrency: 4 },
            )
          : prepared.map((image) => ({
              bytes: image.bytes,
              url: undefined,
              ...(image.altText ? { altText: image.altText } : {}),
            }))
        const publishers = (yield* makePublishers(account, {
          linkedin: env.LINKEDIN_API_VERSION,
          instagram: env.INSTAGRAM_API_VERSION,
        })).filter((p) => chosen.includes(p.platform))
        const captions: Record<string, string> = {
          linkedin: draft.linkedinText,
          instagram: draft.instagramText,
        }
        const targeted: ReadonlyArray<Publisher> = publishers.map((publisher) => ({
          platform: publisher.platform,
          publish: (post: Post) =>
            publisher.publish({
              ...post,
              text: captions[publisher.platform] ?? post.text,
            }),
        }))
        const results = yield* publishAll(targeted, {
          text: draft.linkedinText || draft.instagramText,
          images,
          ...(draft.link ? { link: draft.link } : {}),
        })
        return describeResult(targeted, results)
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
