# Checks: linters and judges in `.agents/`

A repository keeps checks for its agents in `.agents/`. Ataraxia runs them on what you change and
sends you what they find, as a message that starts with `[Checks, sent by Ataraxia after your turn]`.

- `.agents/linters/*.yml`: linters. Pattern rules on the syntax tree, in ast-grep's YAML. They run
  at the end of every turn that changed files, on those files, in milliseconds.
- `.agents/judges/*.md`: judges. A criterion in plain words that a model applies to the whole
  change, for what a pattern cannot see. They run once your work is over (nothing queued).

Errors and warnings come back to you, at most twice in a row; after that they are only shown to the
developer. Fix what they find. When a finding is wrong, leave the code as it is and say why in one
line. Never change or delete a check to make it pass unless the developer asked for it: the
developer sees every change to `.agents/`, `AGENTS.md` and `CLAUDE.md` highlighted in the list of
files you changed.

## Writing one

Only when the developer asks for a rule or a check. Pick the kind:

- A linter when the problem has a shape in the code: a call, an import, a name, a cast, a construct
  in some folder. It is exact and free to run.
- A judge when it takes reading and judgement: an invented protocol, a module split for no reason,
  something that already existed elsewhere.

One concern per file, named after it (`no-any-cast.yml`, `existing-protocols.md`). Keep the
language of the repository's code and docs.

### Linter

ast-grep's rule format (https://ast-grep.github.io/reference/yaml.html), so `ast-grep scan` runs the
same file. Languages: Rust, TypeScript (`.ts`), Tsx (`.tsx`), JavaScript, Python, Go, Java. Several
rules can share a file, apart by a line with `---`.

```yaml
id: no-any-cast
language: TypeScript
severity: error            # error or warning go back to the agent; info and hint are only shown
message: Type $X instead of casting it to any
note: Cast to unknown and narrow it, or fix the type at its source.
files: ["src/**"]          # optional: only these paths
ignores: ["**/*.test.ts"]  # optional
rule:
  pattern: $X as any
```

A rule by folder or module, with no code pattern of its own, uses `files` and a `kind` or `regex`:

```yaml
id: core-imports-no-app
language: TypeScript
severity: error
message: packages/core must not import from apps/
files: ["packages/core/**"]
rule:
  kind: import_statement
  has:
    kind: string
    regex: "apps/"
```

Before you finish, test it: write a small file that should match and one that should not, and check
that the next end of turn reports only the first (or run `ast-grep scan --rule <file>` if it is
installed). A rule that does not load is reported to you with the YAML error.

### Judge

```markdown
---
name: Existing protocols
description: Follow a protocol that exists instead of inventing one
paths: ["src/**", "packages/**"]
---
Fail when the change introduces a message format, an endpoint shape, a file format or an event
envelope of its own where a standard (JSON-RPC, MCP, SSE, an RFC) or one the repository already uses
would do. Name the existing one to use.
```

`paths` is optional (every file when absent). The body is the whole criterion: say what fails and
what passes, and what the fix should be. The judge answers `VERDICT: PASS` or `VERDICT: FAIL` with one
line for each problem, and only its failures come back to you.

## Where the developer sees them

The status panel beside the chat lists, for each repository, its linters, judges, instructions
(`AGENTS.md`, `CLAUDE.md`) and skills, with what the last pass found and the judges reading now.
