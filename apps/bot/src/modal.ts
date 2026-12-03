import { Schema } from "effect"

const TextInput = Schema.Struct({
  type: Schema.Literal(4),
  custom_id: Schema.String,
  value: Schema.String,
})

const FileUpload = Schema.Struct({
  type: Schema.Literal(19),
  custom_id: Schema.String,
  values: Schema.optional(Schema.Array(Schema.String)),
})

const Label = Schema.Struct({
  type: Schema.Literal(18),
  component: Schema.Union([TextInput, FileUpload]),
})

const ActionRow = Schema.Struct({
  type: Schema.Literal(1),
  components: Schema.Array(TextInput),
})

const Component = Schema.Union([Label, ActionRow])

export const Attachment = Schema.Struct({
  url: Schema.String,
  content_type: Schema.optional(Schema.NullOr(Schema.String)),
  size: Schema.Number,
})
export type Attachment = typeof Attachment.Type

export const Attachments = Schema.Record(Schema.String, Attachment)

const Submission = Schema.Struct({
  components: Schema.Array(Component),
  resolved: Schema.optional(
    Schema.Struct({
      attachments: Schema.optional(Attachments),
    }),
  ),
})
export type Submission = typeof Submission.Type

export const decodeSubmission = Schema.decodeUnknownOption(Submission)
export const decodeAttachments = Schema.decodeUnknownOption(Attachments)

type ModalField = typeof TextInput.Type | typeof FileUpload.Type

const flatten = (submission: Submission): Array<ModalField> => {
  const fields: Array<ModalField> = []
  for (const component of submission.components) {
    if ("component" in component) fields.push(component.component)
    else fields.push(...component.components)
  }

  return fields
}

export const modalValue = (submission: Submission, customId: string) => {
  const component = flatten(submission).find((item) => item.custom_id === customId)

  return component && "value" in component ? component.value : undefined
}

export const modalUpload = (submission: Submission, customId: string) => {
  const component = flatten(submission).find(
    (item) => item.type === 19 && item.custom_id === customId,
  )

  return component && "values" in component && component.values ? component.values : []
}

export const modalAttachments = (submission: Submission) => submission.resolved?.attachments ?? {}
