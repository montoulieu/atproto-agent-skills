// An error the agent can act on: a stable code, what happened, and what to do next.

/** Error for invalid command-line usage (exit code 2; message is the usage text). */
export class UsageError extends Error {}

/** Actionable error carrying a stable `code`, human-readable `message`, and optional next-step `hint`. */
export class AtagentError extends Error {
  constructor(code, message, hint) {
    super(message)
    this.name = 'AtagentError'
    this.code = code
    this.hint = hint
  }
}
