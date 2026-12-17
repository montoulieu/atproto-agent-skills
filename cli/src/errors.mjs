// An error the agent can act on: a stable code, what happened, and what to do next.

export class AtagentError extends Error {
  constructor(code, message, hint) {
    super(message)
    this.name = 'AtagentError'
    this.code = code
    this.hint = hint
  }
}
