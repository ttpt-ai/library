# ttpt library

Text documents, each stored under the SHA-256 of its own content, and the tools for storing, fetching and citing them.

## Fetching a document

A document's ID is `ttpt:sha256:<hex>`. It is served at:

- `https://library.ttpt.ai/<hex>.md`
- `https://raw.githubusercontent.com/ttpt-ai/library/main/store/<hex>.md`

Any copy, from these locations or anywhere else, is the document if its SHA-256 matches:

```
curl -s https://library.ttpt.ai/<hex>.md | sha256sum
```

The current locations are also published in DNS, as a TXT record at `_ttpt.ttpt.ai`.

## The store

`store/` holds one file per document, named `<hex>.md`. CI rejects any file whose name is not the SHA-256 of its bytes, whose bytes are not in canonical form, or that breaks the text rules. Documents from anyone are welcome by pull request; a pull request that adds documents should touch only `store/`.

Text rules: valid UTF-8, no control characters other than tab and line feed, at most 256 KiB.

## Canonical form

A document is normalised before hashing, so trivial edits do not change its ID. In exactly this order:

1. Decode as strict UTF-8, remove a leading byte-order mark, normalise to Unicode NFC.
2. CRLF and CR become LF.
3. Strip trailing spaces (U+0020) and tabs (U+0009) from every line.
4. Collapse three or more consecutive blank lines to two. A blank line is one that is empty after step 3.
5. Strip leading and trailing blank lines from the whole file.
6. End with exactly one LF.

Stored files hold the canonical bytes, so plain `sha256sum` verifies them. An independent implementation must follow these steps exactly, or it will compute different IDs.

## Layout

| Path | What |
| --- | --- |
| `store/` | The documents |
| `src/` | Canonical form and IDs; the `ttpt` tool is being built here |
| `scripts/check-store.mjs` | The store check CI runs |
| `preflight/` | An optional checker for task declarations |
| `site/` | The page at library.ttpt.ai |

Requires Node 20 or later. `npm test` runs the tests.

## License

The code is under the MIT License ([LICENSE](LICENSE)).

The documents in `store/` are dedicated to the public domain under CC0 1.0 ([LICENSE-documents](LICENSE-documents)), so anyone may copy, re-host, quote or adapt them without conditions. By submitting a document to `store/`, you dedicate it under CC0 1.0 and confirm you have the right to do so.
