// atagent needs Node 24 or newer. On an older one it would fail somewhere in
// the middle, with a message that does not say why. bin/atagent.mjs asks here
// first. This file imports nothing, so it loads on any Node that runs modules.

export const MIN_NODE = 24

// The error to print, as one JSON line, or null when this Node will do.
export function nodeTooOld(version = process.versions.node) {
  const major = Number(String(version).split('.')[0])
  if (major >= MIN_NODE) return null
  return {
    error: 'NodeTooOld',
    message: `atagent needs Node ${MIN_NODE} or newer, and this is Node ${version}.`,
    hint: `Install Node ${MIN_NODE} or newer (from nodejs.org, or with a version manager: nvm install ${MIN_NODE}), then run the command again.`,
  }
}
