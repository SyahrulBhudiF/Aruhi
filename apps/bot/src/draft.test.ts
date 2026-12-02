import { describe, expect, it } from "vitest"
import { draftComponents, draftFooter, selectionOf } from "./draft.ts"

describe("selectionOf", () => {
  it("reads the list from a publish custom id", () => {
    expect(selectionOf("publish:linkedin")).toEqual(["linkedin"])
    expect(selectionOf("publish:linkedin,instagram")).toEqual(["linkedin", "instagram"])
    expect(selectionOf("publish:")).toEqual([])
  })

  it("reads the list from a toggle custom id", () => {
    expect(selectionOf("toggle:linkedin:linkedin,instagram")).toEqual(["linkedin", "instagram"])
    expect(selectionOf("toggle:instagram:")).toEqual([])
  })
})

const ids = (row: { components: ReadonlyArray<unknown> }) =>
  row.components.map((c) =>
    "custom_id" in (c as object) ? (c as { custom_id: string }).custom_id : "",
  )

describe("draftComponents", () => {
  it("offers a toggle per connected platform and encodes the selection", () => {
    const rows = draftComponents(["linkedin", "instagram"], ["linkedin", "instagram"])
    expect(rows).toHaveLength(2)
    expect(ids(rows[0]!)).toEqual([
      "toggle:linkedin:linkedin,instagram",
      "toggle:instagram:linkedin,instagram",
    ])
    expect(ids(rows[1]!)).toEqual(["publish:linkedin,instagram", "cancel"])
  })

  it("skips toggles when only one platform is connected", () => {
    const rows = draftComponents(["linkedin"], ["linkedin"])
    expect(rows).toHaveLength(1)
    expect(ids(rows[0]!)).toEqual(["publish:linkedin", "cancel"])
  })

  it("marks selected platforms and keeps an empty selection explicit", () => {
    const rows = draftComponents(["linkedin", "instagram"], ["instagram"])
    const labels = rows[0]!.components.map((c) =>
      "label" in (c as object) ? (c as { label: string }).label : "",
    )
    expect(labels).toEqual(["⬜ LinkedIn", "✅ Instagram"])
    expect(draftFooter(["instagram"])).toBe("Draft for Instagram — nothing is posted yet")
    expect(draftFooter([])).toBe("No platform selected — pick at least one")
  })
})
