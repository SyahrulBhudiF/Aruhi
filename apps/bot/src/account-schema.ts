import { Schema } from "effect"

export const PlatformSchema = Schema.Literals(["linkedin", "instagram"])
export type Platform = typeof PlatformSchema.Type

export const AccountTokenSchema = Schema.NullOr(Schema.RedactedFromValue(Schema.String))

export const AccountConfigSchema = Schema.Struct({
  linkedin: Schema.optional(AccountTokenSchema),
  instagram: Schema.optional(AccountTokenSchema),
})

export type AccountConfig = typeof AccountConfigSchema.Type
