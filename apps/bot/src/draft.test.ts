import { describe, expect, it } from "vitest"
import { draftComponents, draftEmbeds, draftFooter, readDraft, selectionOf } from "./draft.ts"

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
    expect(ids(rows[1]!)).toEqual([
      "edit:linkedin,instagram",
      "alt:linkedin,instagram",
      "publish:linkedin,instagram",
      "cancel",
    ])
  })

  it("skips toggles when only one platform is connected", () => {
    const rows = draftComponents(["linkedin"], ["linkedin"])
    expect(rows).toHaveLength(1)
    expect(ids(rows[0]!)).toEqual(["edit:linkedin", "alt:linkedin", "publish:linkedin", "cancel"])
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

const content = {
  linkedinText: "LinkedIn caption",
  instagramText: "Instagram caption",
  images: [
    { url: "https://cdn.example/one.png", altText: "First image" },
    { url: "https://cdn.example/two.png", altText: "Second image" },
  ],
}

describe("draftEmbeds", () => {
  it("keeps captions whole and gives each image its own alt text", () => {
    const embeds = draftEmbeds(["linkedin", "instagram"], ["linkedin"], content)

    expect(embeds).toHaveLength(4)
    expect(embeds[0]).toMatchObject({
      title: "LinkedIn caption",
      description: "LinkedIn caption",
    })
    expect(embeds[0]?.fields).toBeUndefined()
    expect(embeds[0]?.image).toBeUndefined()
    expect(embeds[1]).toMatchObject({
      title: "Instagram caption",
      description: "Instagram caption",
    })
    expect(embeds[1]?.footer).toBeUndefined()
    expect(embeds[2]).toMatchObject({
      title: "Image 1",
      image: { url: "https://cdn.example/one.png" },
      fields: [{ name: "Alt text", value: "First image" }],
    })
    expect(embeds[3]).toMatchObject({
      title: "Image 2",
      image: { url: "https://cdn.example/two.png" },
      fields: [{ name: "Alt text", value: "Second image" }],
      footer: { text: "Draft for LinkedIn — nothing is posted yet" },
    })
    expect(readDraft(embeds, ["linkedin", "instagram"])).toEqual(content)
  })

  it("round-trips a single Instagram caption", () => {
    const instagramOnly = {
      linkedinText: "",
      instagramText: "Instagram caption",
      images: [{ url: "https://cdn.example/one.png", altText: "First image" }],
    }
    const embeds = draftEmbeds(["instagram"], ["instagram"], instagramOnly)

    expect(embeds).toHaveLength(2)
    expect(embeds[0]).toMatchObject({
      title: "Instagram caption",
      description: "Instagram caption",
    })
    expect(embeds[1]).toMatchObject({
      title: "Image 1",
      image: { url: "https://cdn.example/one.png" },
      fields: [{ name: "Alt text", value: "First image" }],
      footer: { text: "Draft for Instagram — nothing is posted yet" },
    })
    expect(readDraft(embeds, ["instagram"])).toEqual(instagramOnly)
  })

  it("falls back to the first caption when a platform caption is missing", () => {
    const embeds = draftEmbeds(["linkedin"], ["linkedin"], content)

    expect(readDraft(embeds, ["linkedin", "instagram"])).toEqual({
      linkedinText: "LinkedIn caption",
      instagramText: "LinkedIn caption",
      images: content.images,
    })
  })

  it("reads the shared alt text from an older single-image draft", () => {
    const embeds = [
      {
        description: "Old caption",
        image: { url: "https://cdn.example/old.png" },
        fields: [{ name: "Alt text", value: "Old alt" }],
      },
    ]

    expect(readDraft(embeds, ["linkedin"])).toEqual({
      linkedinText: "Old caption",
      instagramText: "",
      images: [{ url: "https://cdn.example/old.png", altText: "Old alt" }],
    })
  })
})
