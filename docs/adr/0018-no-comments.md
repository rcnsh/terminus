# Keep code free of comments

Comments repeated the code, drifted from it and gave workarounds the
appearance of deliberate decisions. At removal they occupied roughly one
line in seven. A "why only" exception depended on each author's judgement.

Use names and structure for implementation details. Write a short
[decision record](README.md) when another maintainer might reasonably
reverse a deliberate trade-off. Put a constraint in the guide for the task
it affects, and [dated feed evidence](../reports/feed-observations.md) in
reports. Link to that source where needed. Log a workaround as an issue.
A change can need no prose at all.

[The scanner](../../scripts/comments.mjs) runs under `pnpm lint`. It
exempts machine directives, shebangs, action pins and migration contracts.
The baseline is a ratchet for imports and `--update` only lowers it.
