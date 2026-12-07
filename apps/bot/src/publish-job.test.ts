import { expect, it } from "vitest"
import type { PublishOutcome } from "./draft-state.ts"
import {
  describeOutcomes,
  isRetryable,
  mergeOutcomes,
  resultContent,
  resultFooter,
  retryComponents,
} from "./publish-job.ts"

it("never retries an uncertain network failure", () => {
  expect(isRetryable("network")).toBe(false)
  expect(isRetryable("auth")).toBe(true)
  expect(isRetryable("rate_limit")).toBe(true)
  expect(isRetryable("rejected")).toBe(true)
})

it("merges a retry without touching successful outcomes", () => {
  const linkedin: PublishOutcome = {
    platform: "linkedin",
    ok: true,
    url: "https://www.linkedin.com/feed/update/urn:li:share:1",
  }
  const instagram: PublishOutcome = {
    platform: "instagram",
    ok: false,
    reason: "auth",
    message: "Expired",
    retryable: true,
  }
  const retried: PublishOutcome = {
    platform: "instagram",
    ok: true,
    url: "https://www.instagram.com/p/abc",
  }

  expect(mergeOutcomes([linkedin, instagram], [retried])).toEqual([linkedin, retried])
})

it("describes mixed outcomes and only offers a retry for definitive failures", () => {
  const linkedin: PublishOutcome = {
    platform: "linkedin",
    ok: true,
    url: "https://www.linkedin.com/feed/update/urn:li:share:1",
  }
  const instagram: PublishOutcome = {
    platform: "instagram",
    ok: false,
    reason: "auth",
    message: "Expired",
    retryable: true,
  }

  expect(describeOutcomes([linkedin, instagram])).toBe(
    "✅ **LinkedIn** — https://www.linkedin.com/feed/update/urn:li:share:1\n❌ **Instagram** (auth) — Expired",
  )
  expect(resultContent([linkedin, instagram])).toContain("Use **Retry failed**")
  expect(resultFooter([linkedin, instagram])).toBe("Published to LinkedIn; Instagram failed")
  expect(retryComponents([linkedin, instagram])).toHaveLength(1)
})

it("does not offer a retry for a network failure", () => {
  const network: PublishOutcome = {
    platform: "instagram",
    ok: false,
    reason: "network",
    message: "Timed out",
    retryable: false,
  }

  expect(resultFooter([network])).toBe("Nothing published")
  expect(resultContent([network])).toContain("Check the platform before retrying.")
  expect(retryComponents([network])).toHaveLength(0)
})

it("does not add a retry hint for a non-retryable rejected failure", () => {
  const rejected: PublishOutcome = {
    platform: "linkedin",
    ok: false,
    reason: "rejected",
    message: "Discord returned 404. The draft may be too old, run /post again.",
    retryable: false,
  }

  expect(resultContent([rejected])).not.toContain("Retry failed")
  expect(resultContent([rejected])).not.toContain("Check the platform before retrying.")
  expect(resultFooter([rejected])).toBe("Nothing published")
})
