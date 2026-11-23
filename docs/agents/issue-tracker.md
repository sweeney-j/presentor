# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues in `sweeney-j/presentor`. Use the `gh` CLI (`/opt/homebrew/bin/gh`) for all operations.

> **SSH alias note:** `origin` uses the SSH host alias `git@github-personal:sweeney-j/presentor.git`. Pass `-R sweeney-j/presentor` (or ensure `gh repo set-default sweeney-j/presentor` has been run) so `gh` resolves the repository cleanly.

## Conventions

- **Create an issue**: `gh issue create -R sweeney-j/presentor --title "..." --body "..."`. Use `--body-file` or a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> -R sweeney-j/presentor --json number,title,body,labels,comments`.
- **List issues**: `gh issue list -R sweeney-j/presentor --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create -R sweeney-j/presentor --parent <parent> ...`, or `gh issue edit <parent> -R sweeney-j/presentor --add-sub-issue <child>` afterwards (`gh` 2.94+). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create -R sweeney-j/presentor --blocked-by <n>,<n> ...` or `gh issue edit <child> -R sweeney-j/presentor --add-blocked-by <blocker>` (`gh` 2.94+). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/sweeney-j/presentor/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable).
- **Comment on an issue**: `gh issue comment <number> -R sweeney-j/presentor --body "..."`
- **Apply / remove labels**: `gh issue edit <number> -R sweeney-j/presentor --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> -R sweeney-j/presentor --body "..."`, then `gh issue close <number> -R sweeney-j/presentor`.

File issues only into `sweeney-j/presentor`. Never file into `mattpocock/skills`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

Create a GitHub issue in `sweeney-j/presentor`.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create -R sweeney-j/presentor --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open children, drop any with an open blocker or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> -R sweeney-j/presentor --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> -R sweeney-j/presentor --body "<answer>"`, then `gh issue close <n> -R sweeney-j/presentor`, then append a context pointer (gist + link) to the map's Decisions-so-far.
