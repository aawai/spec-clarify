export { generatePassword, hashPassword, verifyPassword } from "./auth.js";
export {
  backupDatabase,
  openDatabase,
  openDatabaseIfExists,
  type BackupResult,
} from "./store/database.js";
export {
  commentNeedsReply,
  ENTRY_LABELS,
  EntryStore,
  RESOLUTION_LABELS,
  type AckDiscussionResult,
  type AtomicResolveResult,
  type DiscussionAck,
  type Entry,
  type EntryAnchor,
  type EntryKind,
  type EntryRetraction,
  type ItemActivity,
  type ItemAssignment,
  type NewDiscussionAck,
  type NewItemAssignment,
  type Resolution,
  type ResolutionAction,
  type RetractCommentInput,
  type RetractResult,
  type StoreVersionSnapshot,
} from "./store/entries.js";
export { CURRENT_SCHEMA_VERSION, runMigrations } from "./store/migrations.js";
export {
  allowedScopesForRole,
  PAT_PREFIX,
  parseTokenScopes,
  TOKEN_SCOPE_LABELS,
  TOKEN_SCOPES,
  TokenStore,
  type ApiToken,
  type ApiTokenWithOwner,
  type AuthenticatedToken,
  type TokenScope,
} from "./store/tokens.js";
export {
  canClarify,
  canComment,
  canResolve,
  isAdmin,
  ROLE_LABELS,
  ROLES,
  UserStore,
  validateUsername,
  type Role,
  type User,
  type UserSession,
} from "./store/users.js";
export { createApp, type AppOptions } from "./web/app.js";
