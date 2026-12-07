import { Effect, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { DiscordREST, type Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount, platformLabel } from "../accounts.ts"
import { activeDraft, draftEmbeds, draftState, inactiveDraft, readDraft } from "../draft.ts"
import { Background, Env } from "../env.ts"
import {
  describeOutcomes,
  failedOutcomes,
  mergeOutcomes,
  publishTo,
  resultContent,
  resultFooter,
  retryComponents,
} from "../publish-job.ts"
import { NO_MENTIONS, UPDATE_MESSAGE, say } from "../responses.ts"

export const retry = Ix.messageComponent(
  Ix.id("retry"),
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
    const claimed = yield* draftState(env.DRAFTS, access.id, (stub) =>
      stub.retry(access.expiresAt, platforms),
    )
    if (Result.isFailure(claimed)) return say("Could not confirm the retry. Try again shortly.")
    if (claimed.success.retrying) return say("A retry is already in progress.")
    if (claimed.success.missing.length > 0)
      return say(
        `Reconnect ${claimed.success.missing.map(platformLabel).join(", ")} before retrying.`,
      )
    if (!claimed.success.claimed)
      return say(claimed.success.summary ?? "This draft is already closed or retrying.")

    const previous = claimed.success.outcomes
    const failed = claimed.success.failed
    const originalPlatforms = previous.map((outcome) => outcome.platform)
    const resultPlatforms = originalPlatforms.filter((platform) => platforms.includes(platform))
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
          Effect.catch(() => Effect.logWarning("Could not update the retry message")),
        )

    background.run(
      publishTo(env, account, draft, failed).pipe(
        Effect.timeout("22 seconds"),
        Effect.catchTags({
          DownloadError: (error) =>
            Effect.succeed(failedOutcomes(failed, "rejected", error.message, false)),
          ImageError: (error) =>
            Effect.succeed(failedOutcomes(failed, "rejected", error.message, false)),
          TimeoutError: () =>
            Effect.succeed(
              failedOutcomes(
                failed,
                "network",
                "Publishing timed out. Check each platform before retrying.",
                false,
              ),
            ),
        }),
        Effect.catchCause(() =>
          Effect.logError("Retry failed unexpectedly").pipe(
            Effect.as(
              failedOutcomes(
                failed,
                "network",
                "Unexpected publish error. Check each platform before retrying.",
                false,
              ),
            ),
          ),
        ),
        Effect.map((retried) => mergeOutcomes(previous, retried)),
        Effect.tap((outcomes) =>
          Effect.all(
            [
              draftState(env.DRAFTS, access.id, (stub) =>
                stub.finish(outcomes, describeOutcomes(outcomes)),
              ).pipe(
                Effect.flatMap((saved) =>
                  Result.isFailure(saved)
                    ? Effect.logWarning("Could not save the retry result")
                    : Effect.void,
                ),
              ),
              edit(
                resultContent(outcomes),
                draftEmbeds(resultPlatforms, resultPlatforms, draft, resultFooter(outcomes)),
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

    return {
      type: UPDATE_MESSAGE,
      data: {
        content: "⏳ Retrying…",
        embeds: interaction.message.embeds ?? [],
        components: [],
      },
    } as const
  }),
)
