// The command modules, when the tool runs as one bundled file (dist/atagent.mjs).
// A bundle has no commands/ folder to read, so build.mjs replaces this file with
// one that imports every module in that folder and lists them here as
// [file name, module] pairs. Run from the sources, it stays null and
// loadCommands reads the folder (src/commands.mjs).
/** Bundled `[fileName, module]` command pairs injected by `build.mjs`, or `null` when running from source. */
export const BUNDLED_COMMANDS = null
