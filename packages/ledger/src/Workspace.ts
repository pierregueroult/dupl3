import { Schema } from "effect"

// A workspace is the isolation boundary for all financial data: accounts,
// journal entries and postings all belong to exactly one workspace, and no
// posting may reference an account of another workspace. Milestone 01 maps
// one workspace per user (seeded at registration); shared household
// workspaces can come later.
export const Workspace = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})
export type Workspace = typeof Workspace.Type
