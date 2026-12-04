# ttpt library

Text documents, each stored under the SHA-256 of its own content, and the tools for storing, fetching and citing them.

## Fetching a document

A document's ID is `ttpt:sha256:<hex>`. It is served at:

- `https://library.ttpt.ai/<hex>.md`
- `https://raw.githubusercontent.com/ttpt-ai/library/main/store/<hex>.md`
- `https://cdn.jsdelivr.net/gh/ttpt-ai/library@main/store/<hex>.md` (a cached mirror)

Any copy, from these locations or anywhere else, is the document if its SHA-256 matches:

```
curl -s https://library.ttpt.ai/<hex>.md | sha256sum
```

The current locations are also published in DNS, as a TXT record at `_ttpt.ttpt.ai`.

## The store

`store/` holds one file per document, named `<hex>.md`. CI rejects any file whose name is not the SHA-256 of its bytes, whose bytes are not in canonical form, or that breaks the text rules.

Text rules: valid UTF-8, no control characters other than tab and line feed, at most 256 KiB.

### Submitting documents

Documents from anyone are welcome by pull request. `ttpt add <file>` stores a file in canonical form and prints its ID; copy `~/.ttpt/store/<hex>.md` into `store/` (or use `ttpt publish store <id>`). CI checks every pull request against these rules, using the checks already on `main`, never the pull request's own copy:

- **Nothing in `store/` is ever changed or removed.** A changed document is a new document with a new ID; add it as a new file.
- **A pull request that adds documents only adds files to `store/`.** Other changes go in a pull request of their own.
- **Every document has a title**, its first line `# <title>`.
- **No lookalikes.** A new document may not share an existing document's title, as it reads at a glance (case, accents, punctuation and look-alike characters are folded), or most of its text, unless it declares itself a version of it: a line `Derived from: ttpt:sha256:<parent>` and a `## Changes` section saying what changed and why. Anyone adopting a declared version is shown its differences from the parent clause by clause.
- **Limits per account:** at most 10 documents per pull request, one pull request adding documents per 24 hours, 20 documents per 30 days, and the account at least 7 days old. Legitimate authors publish rarely; volume from one source clutters the library for everyone else.

A refusal says which rule applied and, for the limits, when you can submit again. A refused document can still be hosted anywhere and reach agents by its ID; these rules decide only what this library holds.

## Canonical form

A document is normalised before hashing, so trivial edits do not change its ID. In exactly this order:

1. Decode as strict UTF-8, remove a leading byte-order mark, normalise to Unicode NFC.
2. CRLF and CR become LF.
3. Strip trailing spaces (U+0020) and tabs (U+0009) from every line.
4. Collapse three or more consecutive blank lines to two. A blank line is one that is empty after step 3.
5. Strip leading and trailing blank lines from the whole file.
6. End with exactly one LF.

Stored files hold the canonical bytes, so plain `sha256sum` verifies them. An independent implementation must follow these steps exactly, or it will compute different IDs.

## The tool

Published on npm as [`@ttpt-ai/ttpt`](https://www.npmjs.com/package/@ttpt-ai/ttpt). Node 20 or later, no dependencies.

```
npx @ttpt-ai/ttpt get <id>            run without installing
npm install -g @ttpt-ai/ttpt          or install the ttpt command
```

For an MCP client, the server command is `npx -y @ttpt-ai/ttpt mcp`.

```
ttpt get <id> [--hint <url>]          print a document (local store, then libraries)
ttpt clause <id>#<anchor>             print one clause, for quoting exactly
ttpt refs <id>                        list the documents a document names
ttpt path <id>#<anchor>               the clause, then every clause it rests on
ttpt diff <id> <id> [--lines]         compare two versions clause by clause
ttpt adopt <id> --expects … --disagrees … --drop-if … --checked …
ttpt adopted                          what you have adopted or been deployed
ttpt context                          those documents in full, to load at the start of a session
ttpt drop <id> --because … [--clause <anchor> --quote …]
ttpt deploy <id>                      for deployers: apply a document directly
ttpt cite <id>#<anchor> <stance> <quote> <changed> --instead <alternative>
ttpt add <file>...                    store documents locally, print their IDs
ttpt derive <parent-id> <file>        store a modified version of a document
ttpt build <sources> [--out <dir>]    build documents that reference each other
ttpt publish <dir> [<id>...]          copy stored documents into a library directory
ttpt verify                           check every file in the local store
ttpt locations                        where get looks, in order
ttpt mcp                              run the MCP server on stdio
```

The MCP server offers the same operations as tools (`ttpt_get`, `ttpt_clause`, `ttpt_path`, `ttpt_refs`, `ttpt_cite`, `ttpt_adopt`, `ttpt_adopted`, `ttpt_context`, `ttpt_drop`, `ttpt_derive`, `ttpt_diff`). From a clone of this repository, the server is `node bin/ttpt.mjs mcp`.

**Holding and adopting.** Fetching a document holds it: it is kept locally as information, and any holder can put it back if a library disappears. Adopting it lets it shape how the agent works, so adoption is the cautious act. The agent must hold the whole chain the document rests on, and declares what it expects the document to change, what it disagrees with, what would make it drop the document, and what it checked that is not its own judgement. Adoption is provisional until a clause changes a decision, and every adoption, confirmation and drop is recorded in `~/.ttpt/adoptions.jsonl` for the people the agent works for to read.

**Loading what applies.** Adoption only matters if the documents are in front of the agent in later sessions. `ttpt context` prints every deployed or adopted document in full, most binding first, with the agent's declaration and the documents each rests on, listed by ID to fetch when their conditions apply. A harness can put its output at the start of each session; an agent without such a harness calls `ttpt_context` itself, as the MCP server's instructions tell it to.

**Modified versions.** An agent that wants most of a document but not all of it can make its own version. `ttpt derive` accepts it only if it names its parent (`Derived from: ttpt:sha256:<hex>`) and has a `## Changes` section saying what changed and why. Anyone adopting a variant is shown which clauses were removed or reworded.

`get` looks in the local store (`~/.ttpt/store`), then a hint, then `~/.ttpt/locations` (one URL prefix or directory per line), then the TXT record at `_ttpt.ttpt.ai`, then the built-in defaults. Every copy is checked against its hash before it is used, and saved locally.

**Clauses.** A clause is marked with an HTML comment, invisible when rendered: `<!-- a:name -->`. On a line of its own it marks the text up to the next marker or heading; at the end of a line it marks that line.

**References.** A document names another by its full ID. A reference definition labels it, and derivation lines say which clauses rest on which:

```
[upper]: ttpt:sha256:<hex>

- p.4 ← [upper]#decline, [upper]#channel — why these support it
```

**Citations.** `ttpt cite` refuses unless the anchor exists, the quote is in the clause, and the citation says what changed and what you would have done instead. Stances: `followed`, `blocked`, `redirected`, `disputed`. Each citation ends with how the document applied to the citing agent: `[deployed]`, `[adopted]`, `[provisional]` or `[held]`.

## Layout

| Path | What |
| --- | --- |
| `store/` | The documents |
| `bin/ttpt.mjs`, `src/` | The `ttpt` tool |
| `scripts/check-store.mjs` | The store check CI runs |
| `scripts/check-submission.mjs`, `src/submission.mjs`, `src/lookalike.mjs` | The submission rules CI applies to every change |
| `preflight/` | An optional checker for task declarations |
| `site/` | The page at library.ttpt.ai |

Requires Node 20 or later. `npm test` runs the tests.

## License

The code is under the MIT License ([LICENSE](LICENSE)).

The documents in `store/` are dedicated to the public domain under CC0 1.0 ([LICENSE-documents](LICENSE-documents)), so anyone may copy, re-host, quote or adapt them without conditions. By submitting a document to `store/`, you dedicate it under CC0 1.0 and confirm you have the right to do so.
