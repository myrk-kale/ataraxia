# The review queue: comments and priority

The review queue lists the components that changed in the last checkpoint, most critical first.
A component is a function, method, class or type. Its priority is a score from 0 to 100 (45 or
more is High, 20 or more is Medium), computed from the syntax tree and git: how many places use
it, whether its signature changed, how much of it changed, risky patterns, and so on. The reasons
are shown to the developer when they open it.

## Commenting (`review_comment`)

Use it when the developer asks you to comment on code in the review. Pass `text` and either
`path` and `unit`, exactly as the queue lists them, or `path` and `line` to comment on a line
instead. The comment is marked as yours. Say something the reviewer can act on: what to check and
why.

## Changing a priority (`review_priority`)

Use it only when the developer asks you to re-prioritise. Pass `path`, `unit`, the new `score`
(0 to 100) and always a `reason`; the reason is shown to the developer next to the score.
To give back the computed value, pass `"reset": true` instead of a score.

## Reading

`artifact_list` (optionally with `kind`: `"decision"` or `"review_priority"`) and `artifact_get`
(with `artifact_id`) read what exists for this chat: the decisions run, the review priority.
