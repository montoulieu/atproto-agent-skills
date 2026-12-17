// An error the agent can act on: a stable code, what happened, and what to do next.

// The command was called wrongly: exit code 2, and the usage is the message.
export class UsageError extends Error {}

export class AtagentError extends Error {
  constructor(code, message, hint) {
    super(message)
    this.name = 'AtagentError'
    this.code = code
    this.hint = hint
  }
}
