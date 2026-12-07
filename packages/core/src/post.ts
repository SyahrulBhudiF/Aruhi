/** An opaque platform label such as `"linkedin"`. Core never enumerates the platforms. */
export type Platform = string

/** The account a platform client acts as. Platforms map their own identity into this shape. */
export interface Account {
  readonly id: string
  readonly name: string
}

/** A JPEG, optionally hosted on the public internet for providers that fetch it by URL. */
export interface Image {
  readonly bytes: Uint8Array
  readonly url: string | undefined
  /** Screen-reader description for this image. */
  readonly altText?: string
}

/** An article card for platforms that preview a link instead of attaching media. */
export interface LinkPreview {
  readonly url: string
  readonly title: string
  readonly description?: string
}

export interface Post {
  readonly text: string
  readonly images: ReadonlyArray<Image>
  /** Mutually exclusive with images. */
  readonly link?: LinkPreview
}

export interface Published {
  readonly platform: Platform
  readonly url: string | undefined
}
