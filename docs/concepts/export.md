[Wiki](../README.md) › Concepts › Export

# Export

Use an empty destination on private storage. A public export contains the
repository archive, blobs and a manifest. Check the manifest for missing
files and keep it with the archive. Content checks against CIDs establish
integrity of the downloaded blocks and files. They do not authenticate a
repository signature.

```bash
atagent export alice.example.com --out ./alice-backup
```

A public download can continue with `--resume ./alice-backup`. A Space export
uses its address and an approved account. Check for missing writers. Space
files are excluded. Revoking membership later cannot erase offline copies.
This tool provides no account import or migration.

---

Next: [atproto-portability skill](../../skills/atproto-portability/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
