import { Effect, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { DiscordREST, type Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  availablePlatforms,
  draftEmbeds,
  draftState,
  inactiveDraft,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { Background, Env } from "../env.ts"
import {
  describeOutcomes,
  failedOutcomes,
  publishTo,
  resultContent,
  resultFooter,
  retryComponents,
} from "../publish-job.ts"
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
    const edit = (
      content: string,
      embeds: ReadonlyArray<Discord.RichEmbed>,
      components: ReadonlyArray<Discord.ActionRowComponentForMessageRequest>,
    ) =>
      rest
        .updateOriginalWebhookMessage(env.DISCORD_APPLICATION_ID, interaction.token, {
          payload: { content, embeds, components, allowed_mentions: NO_MENTIONS },
        })
        .pipe(
          Effect.withTracerEnabled(false),
          Effect.timeout("3 seconds"),
          Effect.catch(() => Effect.logWarning("Could not update the draft message")),
        )

    background.run(
      publishTo(env, account, draft, chosen).pipe(
        Effect.timeout("22 seconds"),
        Effect.catchTags({
          DownloadError: (error) =>
            Effect.succeed(failedOutcomes(chosen, "rejected", error.message, false)),
          ImageError: (error) =>
            Effect.succeed(failedOutcomes(chosen, "rejected", error.message, false)),
          TimeoutError: () =>
            Effect.succeed(
              failedOutcomes(
                chosen,
                "network",
                "Publishing timed out. Check each platform before retrying.",
                false,
              ),
            ),
        }),
        Effect.catchCause(() =>
          Effect.logError("Publish failed unexpectedly").pipe(
            Effect.as(
              failedOutcomes(
                chosen,
                "network",
                "Unexpected publish error. Check each platform before retrying.",
                false,
              ),
            ),
          ),
        ),
        Effect.tap((outcomes) =>
          Effect.all(
            [
              draftState(env.DRAFTS, access.id, (stub) =>
                stub.finish(outcomes, describeOutcomes(outcomes)),
              ).pipe(
                Effect.flatMap((saved) =>
                  Result.isFailure(saved)
                    ? Effect.logWarning("Could not save the draft result")
                    : Effect.void,
                ),
              ),
              edit(
                resultContent(outcomes),
                draftEmbeds(chosen, chosen, draft, resultFooter(outcomes)),
                retryComponents(outcomes),
              ),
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
      data: {
        content: "⏳ Publishing…",
        embeds: interaction.message.embeds ?? [],
        components: [],
      },
    } as const
  }),
)
