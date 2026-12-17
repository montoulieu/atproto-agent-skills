[Wiki](../README.md) › Concepts › Writing a schema

# Writing a schema

Use `atagent find`, `app` and `uses` before creating a type. For a new
record, choose a namespace under a domain you control. This example uses a
placeholder domain and stops before publishing.

```bash
atagent schema new com.example.books.rating --record --out rating.json
```

Edit the generated descriptions and fields. Then check the file, compare
with the previous definition if one exists, and inspect DNS.

```bash
atagent schema check rating.json
atagent schema diff rating.json --against previous.json
atagent schema dns com.example.books.rating
```

For a first version omit the diff. Verify the publisher DID and namespace.
Review `atagent help schema` before publishing. A public schema can affect
other clients. Use a new type for incompatible changes.

---

Next: [atproto-lexicon-authoring skill](../../skills/atproto-lexicon-authoring/SKILL.md)
See also: [Commands](../reference/commands.md), [Limits](../reference/limits.md)
