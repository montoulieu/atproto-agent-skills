[Wiki](../README.md) › Concepts › Export

# Export

How `atagent export` saves an offline backup of a public repository or an accessible Space, how integrity is checked, and why account migration stays with your hosting provider.

## Backing up a public account

Any active public account can be exported without signing in. Pass a new or empty destination directory to `--out` (`atagent` creates it owner-only and refuses a non-empty folder with `OutNotEmpty`):

```bash
atagent export alice.example.com --out ./alice-backup
```

An account with many images or videos can produce a large backup. If the download is interrupted, resume into the same directory without starting over:

```bash
atagent export alice.example.com --resume ./alice-backup
```

Resuming against a directory belonging to a different account fails with `ExportMismatch`. Taken-down or deactivated accounts cannot be exported.

## What an export contains

| File | Contents |
| --- | --- |
| `repo.car` | The account's full public repository archive, including its signed commit (public exports) |
| `blobs/<cid>` | Every blob referenced by the repository, named by its content ID (public exports) |
| `members/<did>.jsonl` | In a Space export, one member's records per line |
| `manifest.json` | Who was exported, when, counts of records and files, SHA-256 hashes, and whether the export is complete |

Every downloaded block and blob is verified against its CID before it is saved (`ExportUnverified` if a server returns mismatched bytes), and `repo.car`'s root commit signature is verified against the account's `#atproto` key when present (`signatureVerified: true`). To re-check files later, compare `shasum -a 256 <file>` against `manifest.json`.

Always check `manifest.json` before calling a backup complete: if `"complete": false`, it lists `missing` blobs, `unverified` items, or `incomplete` Space members.

## Backing up a Space

Pass a Space address (`at:space/...`) with a sign-in that can read it:

```bash
atagent export at:space/did:plc:alice/com.example.lists.list/groceries --out ./groceries-backup
```

- A Space export is **private data** shared with you by its members. Keep it on private storage and do not upload or share it without consent. Removing a member later does not erase offline copies already taken.
- Files (blobs) inside a Space are not included in the export.
- If a member's server could not be reached, `manifest.json` marks the export incomplete and names the missing writer.

## Migration and deletion stay outside this tool

`atagent export` only creates an offline backup. Moving an account to a new PDS, importing a repository, or deleting and deactivating an account all modify the account itself and are intentionally refused by `atagent` ([Limits](../reference/limits.md)). Take a fresh export as a safety copy, then use your app or hosting provider's migration and account tools.

---

Next: [Safety](../safety.md)
See also: [Local data](local-data.md), [Private data (Spaces)](private-data.md), [atproto-portability skill](../../skills/atproto-portability/SKILL.md), [Commands: export](../reference/commands.md#export), [Limits](../reference/limits.md)
