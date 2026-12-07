import { Effect, Result } from "effect"
import type * as HttpClient from "effect/http/HttpClient"
import { publishAll, type Post, type Publisher, type PublishError } from "@cm/core"
import { hostImage, prepareImage, type ImageError } from "@cm/storage"
import { Discord, UI } from "dfx"
import { platformLabel } from "./accounts.ts"
import type { AccountConfig, Platform } from "./account-schema.ts"
import type { DraftContent } from "./draft.ts"
import type { PublishOutcome } from "./draft-state.ts"
import { download, type DownloadError } from "./download.ts"
import type { WorkerEnv } from "./env.ts"
import { makePublishers } from "./publishers.ts"

/** Publishes to exactly the given platforms and reports each result independently. */
export const publishTo = (
  env: WorkerEnv,
  account: AccountConfig,
  draft: DraftContent,
  platforms: ReadonlyArray<Platform>,
): Effect.Effect<
  ReadonlyArray<PublishOutcome>,
  DownloadError | ImageError,
  HttpClient.HttpClient
> =>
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
    const images = platforms.includes("instagram")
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
    })).filter((publisher) => platforms.includes(publisher.platform))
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

    return results.map((result, index): PublishOutcome => {
      const platform = publishers[index]!.platform
      return Result.match(result, {
        onSuccess: (published) => ({ platform, ok: true, url: published.url }),
        onFailure: (error) => ({
          platform,
          ok: false,
          reason: error.reason,
          message: error.message,
          retryable: isRetryable(error.reason),
        }),
      })
    })
  }).pipe(Effect.scoped)

/** Network failures may have reached the provider, so they are never retried automatically. */
export const isRetryable = (reason: PublishError["reason"]): boolean => reason !== "network"

export const failedOutcomes = (
  platforms: ReadonlyArray<Platform>,
  reason: PublishError["reason"],
  message: string,
  retryable: boolean,
): ReadonlyArray<PublishOutcome> =>
  platforms.map((platform) => ({ platform, ok: false, reason, message, retryable }))

export const mergeOutcomes = (
  previous: ReadonlyArray<PublishOutcome>,
  retried: ReadonlyArray<PublishOutcome>,
): ReadonlyArray<PublishOutcome> =>
  previous.map((outcome) => retried.find((next) => next.platform === outcome.platform) ?? outcome)

export const describeOutcomes = (outcomes: ReadonlyArray<PublishOutcome>): string =>
  outcomes
    .map((outcome) =>
      outcome.ok
        ? `✅ **${platformLabel(outcome.platform)}**${outcome.url ? ` — ${outcome.url}` : ""}`
        : `❌ **${platformLabel(outcome.platform)}** (${outcome.reason}) — ${outcome.message}${
            outcome.retryable || outcome.reason !== "network"
              ? ""
              : " Check the platform before retrying."
          }`,
    )
    .join("\n")

export const resultContent = (outcomes: ReadonlyArray<PublishOutcome>): string => {
  const summary = describeOutcomes(outcomes)

  return outcomes.some((outcome) => !outcome.ok && outcome.retryable)
    ? `${summary}\n\nUse **Retry failed** to try only the failed platform.`
    : summary
}

export const resultFooter = (outcomes: ReadonlyArray<PublishOutcome>): string => {
  const published = outcomes
    .filter((outcome) => outcome.ok)
    .map((outcome) => platformLabel(outcome.platform))
  const failed = outcomes.filter((outcome) => !outcome.ok)
  if (failed.length === 0) return `Published to ${published.join(" + ")}`
  if (published.length === 0)
    return failed.some((outcome) => outcome.retryable)
      ? "Nothing published — retry the failed platform"
      : "Nothing published"

  return `Published to ${published.join(" + ")}; ${failed
    .map((outcome) => platformLabel(outcome.platform))
    .join(" + ")} failed`
}

export const retryComponents = (
  outcomes: ReadonlyArray<PublishOutcome>,
): ReadonlyArray<Discord.ActionRowComponentForMessageRequest> =>
  outcomes.some((outcome) => !outcome.ok && outcome.retryable)
    ? [
        UI.row([
          UI.button({
            custom_id: "retry",
            label: "Retry failed",
            style: Discord.ButtonStyleTypes.SECONDARY,
          }),
        ]),
      ]
    : []
