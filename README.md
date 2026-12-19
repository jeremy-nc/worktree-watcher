# Worktree Watcher

A bottom-panel tree listing every git worktree under a watched directory, grouped by
repository and labelled by branch.

```
▾ report-service                                    2 worktrees
     main                                                        ~/Code/report-service
     feature/ABC-123-cleanup-pubsub-push-handlers   ABC-123
▾ widget-service                                            3 worktrees
     main                                                        ~/Code/widget-service
     chore/dependabot-config-compliance
     dependabot/gradle/minor-and-patch-bea9c3e41d
```

A worktree with a Claude session leads with that session's title, cut to
`worktreeWatcher.sessionTitleLength` characters (default 28, `0` hides it):

```
Create always-visible VSCod…  test-worktree-watcher
Pull and review dependabot…  dependabot/gradle/minor-and-patch-310c732cac
```

The title goes first because it says what the work *is*, which a branch like
`minor-and-patch-310c732cac` does not; cutting it keeps the branch in view. It is
the most recent session's title, re-read after each scan and whenever a session's
activity changes — which is when Claude generates a title, or you rename one.

The dimmed text on the right is the on-disk folder, shown **only when it disagrees with
the branch** — the `ABC-123` row above is a worktree actually sitting on
`feature/ABC-123-cleanup-…`. Matching folders stay quiet.

## The convention it codifies

```
<root>/<repo>                    main checkout      → .git is a DIRECTORY
<root>/<repo>.worktrees/         worktree container
<root>/<repo>.worktrees/**/      a worktree         → .git is a FILE
```

Three properties of the real layout drive the implementation:

- **The folder name is not the branch.** Nesting under `.worktrees` is arbitrary, and a
  worktree in a folder called `ABC-123` may be on `feature/ABC-123-cleanup-…`. The
  branch is always read from git.
- **Depth varies.** `chore/dependabot-config-compliance` is two levels;
  `dependabot/terraform/infrastructure/minor-and-patch-0ba…` is four. The scanner
  recurses until it finds a `.git` file and prunes branches containing none.
- **Empty prefix directories linger** after `git worktree remove`. Repositories with no
  live worktrees are hidden unless `showEmptyRepositories` is on.

Reading a branch takes no subprocess — two file reads:

```
<worktree>/.git   →  "gitdir: <repo>/.git/worktrees/<name>"
  └─ <that>/HEAD  →  "ref: refs/heads/feature/ABC-123-cleanup-…"
```

## GitHub pull request status

Each worktree row shows the pull request for its branch:

```
▾ feed-importer                                    3 worktrees
     dependabot/gradle/minor-and-patch-8e69e0ae7a    #627 closed
     fix/ABC-984-web-client-5xx                      #469 open · approved
     fix/ABC-983-partition-writer                    #468 open · review required
```

Hover for the title, checks, review decision and a link; right-click for **Open
Pull Request**. A merged or closed PR means nothing is left to push, which the
tooltip says plainly — it is the signal that a worktree can go.

### Filtering the tree

The filter button beside **Check Out Review Requests** opens a short list:

| | Shows |
|---|---|
| **All worktrees** | Everything |
| **Open pull requests** | Worktrees whose pull request is **open**. Drafts, merged and closed, and branches with no pull request yet are hidden. The main checkout and every repository row stay, so the tree keeps its shape and only the branches under each `<repo>.worktrees/` entry come and go |
| **Session…** | A second list of every Claude session recorded anywhere in the tree, newest first, with its title and how many worktrees it touched. Pick one and only those worktrees show, **across repositories**; repositories the session never touched are hidden, as is the main checkout, which never records a session |

The view title says what is on (*open pull requests*, *session: Add the thing*),
and the icon fills in. Right-clicking a worktree with a session offers **Show This
Session's Worktrees** as a shortcut into the third one. The choice is kept per
window in workspace state: it survives a reload, and other windows keep their own.

The session filter shows where a session **started** or what it **created**: the
SessionStart hook records a session in the worktree it starts in, and the
`/worktree-watcher` skill records the creating session in each worktree it makes.
A session that starts in one worktree and `cd`s into another is recorded only in
the first.

VS Code's title bar cannot change a button's icon, so the open and filled states
are two commands with the same handler, swapped by the `worktreeWatcher.filter`
context key.

### Catching up

Every row ends with when its session last wrote to its transcript: `2h ago`,
`yesterday 4:41 pm`, `Mon 6:02 pm`, `24 Nov`. The `$(history)` button beside the
filter turns on **Catch Up**: worktrees touched within
`worktreeWatcher.catchUp.hours` (default 18), newest first, repositories ordered
by their newest worktree, main checkouts and untouched repositories hidden. It
is one button rather than a sort and a filter because it answers one question,
"what was I doing", and the view title says *catching up · last 18h* while it
is on. It is one of the filter kinds, so the filter pick lists it too and the
two are mutually exclusive.

The time is the newest write to any of the worktree's session transcripts, read
with one `stat` per session during the scan.

### Where was I

The `$(compass)` title-bar button, beside Catch Up, opens a quick pick of the
sessions that touched a worktree in the last `worktreeWatcher.whereWasI.days`
(7), newest first and split by day:

```
Where was I                                                            [book]
  Today
  ALR-7672 timeouts          disturbed · fix/ALR-7672-… · draft #2201
    Needs you: decide how to get CI on the three draft PRs…
  Yesterday
  DOS-464 DLQ alerts         offline-data-sync · feature/DOS-464 · draft #438
    last touched 4:41 pm · 1 bot comment · no summary yet
```

Each row is a session: its title, then repository, branch and pull request,
then its note's "Next:" line, or the facts the panel already has when
there is none. Enter opens the session. The row's book shows the full note. The book in
the title writes the missing notes one by one, with progress and a cancel, and
redraws as each lands.

### The focused Claude tab's worktrees

When a Claude chat open as an editor tab is the one you are looking at, the
rows of every worktree its session is recorded in, across repositories, get
a subtle mark: the label takes the purple of the
session branch icon and a `●` sits at
the end. Nothing moves or scrolls. Clicking into a file or this panel keeps
the mark while the chat is still showing in its group.

The tab is matched to its session by title, including the shortened label
Claude Code gives a long one; a label that fits two sessions, or an untitled
new chat, marks nothing. Chats in the sidebar are invisible to other
extensions, so only editor tabs count. Titles are cached and read again when
the worktrees change or a tab matches nothing known.

### Disk use

Each repository row says how much disk its worktrees take, beside the count:
`audience-match-service 14 worktrees · 1.9 GB`. The `.worktrees` folder is
measured with `du` at the lowest priority, one repository at a time, while the
panel is in use: again when a repository's worktrees change, and otherwise
every 30 minutes. Measured on a real `~/Code`, all 37 repositories took 7s, most
of it the 3.7 GB of one; the row shows its count at once and the size when
ready. One window measures and the others read its results from the shared
cache, which also survives a reload. The main checkout is not counted.

There is no cheaper exact figure: a folder's own size is its list of entries,
and git knows only tracked files, while the bulk of a worktree is build output
and dependencies it ignores.

### Draft and ready

Rows whose pull request is a draft have a `$(check)` button that
marks it ready for review, after a confirmation, since its reviewers are
notified at once. Rows whose pull request is open have a
`$(git-pull-request-draft)` button that converts it back to a draft, with no
confirmation. Both run `gh pr ready` on the pull request's URL, so repositories
under any owner work. Once GitHub confirms, the row shows the new state at once,
with no further request, and keeps it while polls catch up: the shared cache can
serve an answer up to a poll interval old, and GitHub's search trails a change by
a few seconds. It follows GitHub again once a poll agrees, or after 10 minutes.

### Next actions

Rows with a session have a `$(lightbulb)` action that works out up to three
things to tell that session next, best first, and lists them under the row:

```
fix/CONN-1361-…  ·  draft #723  ·  3 next actions                   [×]
  ★ Chase a review on #723          Checks are green; it needs an approval   [send]
  • Rebase #723 once #724 merges    It must retarget to main after #724      [send]
  • Recheck #723 for new comments   #724's last round found real issues      [send]
  × Dismiss all
```

Hover an action to see the instruction it types. An action only you can do,
such as asking a person for a review, shows a person icon and has no send
button. The send button types it
into the worktree's session, ready for you to send, and clears the list,
since the session is about to move on.

Claude Code types a prompt in only when it opens a tab for the session, and
ignores one aimed at a tab already open. So when the session's tab is open
and the session is idle, its tab is closed and reopened with the instruction,
resuming it from its transcript. A session that is mid-turn or waiting on a
question would be cut off by that, so it gets the instruction on the
clipboard instead, with its tab brought forward. Address Bot Comments goes
the same way. **Dismiss all**, or the `×` on the
worktree row, rejects them all; **Suggest Next Actions** in the row's menu
asks again.

A headless `claude -p` gets the same digest as a summary, focused on the
branch, plus where the branch stands now: uncommitted files, how the branch
compares with the remote, pull request state, checks, review, unresolved bot threads and the
latest TeamCity build. It answers with JSON, so each action carries a label,
a reason and the instruction.

The comparison with the remote fetches the branch first and matches commits
by their change, not their id. A branch rebased and force-pushed elsewhere,
by gh-stack for example, leaves the worktree holding the same changes under
old ids; counted by id they look unpushed, and pushing them would undo the
rebase. They are reported as an out-of-date copy instead, alongside genuinely
unpushed, behind and diverged branches.

It runs in the background and nothing pops up. While it works the row's
button is a spinner and the row says `working out next…`. Several rows can
be working at once; two run at a time and the rest queue. Asking again on a
row replaces its earlier ask, and an older answer that arrives late is
dropped.

### Summarise

Rows with a session have a `$(book)` action that shows a short note from
Claude about that branch: what it is for and how it fits with the session's
other branches, where its work got to, then the one thing Claude needs from
you:

```
DOS-464 is the self-healing for the dead-letter alerts; it sits on top of
DOS-470, which added the alert policies themselves.

Harry reviewed the alert change at 4:12 pm and I drafted a reply for you.
Nothing has been pushed since.

Next: tell me whether to point the alert at the trigger subscription's backlog
or merge as is; I'd go with the backlog. I'll make the change and push.

Written 2m ago · covers to yesterday 4:41 pm        [Open Session] [Open PR] [Refresh]
```

It is written by a headless `claude -p` (`--no-session-persistence`, no tools,
`worktreeWatcher.summaries.model` to pick the model and `summaries.effort` the
effort, `low` by default since every fact is already in the prompt) from a **digest** of the
transcript, never the transcript itself: your own prompts in the period with
their times, the commands worth noting (pushes, pull requests, tests, detekt),
files edited, what Claude last said, and whether a question is open. A session
can work on several worktrees, so the digest is focused on the one you clicked:
its branch and pull request, the session's other worktrees and their pull
requests, and each command and edit marked as on this branch or elsewhere. A day's
transcript runs to megabytes; the digest is a few kilobytes. The period is
twice `catchUp.hours`, widened to the last few prompts on a quiet day.

The note is kept in `worktree-watcher/summary.md` with when it was written,
what it covers and the transcript length it was written from, so asking again
costs nothing until the session has moved; **Refresh** ignores that. Git removes
the file with the worktree. The summariser, the transcript reader and the store
are ports, so a different model or a different runner is one adapter.

## Bot review comments

Bots comment on a pull request before any person reads it. Each worktree row
counts the review threads that bots have opened and nobody has resolved:

```
     fix/ABC-984-web-client-5xx        #469 draft  ·  3 bot comments  ·  idle
```

Hover for which bots and how many each. A thread counts when it is unresolved
and its opening comment came from an account GitHub types as `Bot`, or from a
login in `worktreeWatcher.reviewBots.extraLogins` (for review bots that post
from an ordinary account). Top-level pull request comments are not threads and
are not counted: bots put summaries there, which need no action. The count
disappears once the pull request is merged or closed.

The threads ride the same single GraphQL request as everything else on the row.

### Address Bot Comments

A draft with bot comments gets an inline `$(robot)` action. It opens the
worktree's most recent Claude session with a prompt typed in, by default

```
/nc-create-pull-request:draft-to-ready 469 --dry
```

and puts the cursor in the box. You press Enter. With `--dry`, `draft-to-ready`
runs its planning phase only: it reads every thread, says which it would fix
and how, and which need your call, and writes nothing. If you want it done,
run the same command without `--dry`; it fixes, pushes, waits for the bots to
re-review and repeats until they have nothing left, stopping once more for your
approval first. A worktree with no session gets a new one seeded the same way.
`worktreeWatcher.reviewBots.addressPrompt` is the template, substituting
`${number}`, `${url}`, `${repository}` and `${branch}`; drop `--dry` there to
make the full run the default. The action shows only on drafts, the one state
`draft-to-ready` works on.

The session that wrote the code does the work. The extension never starts a
Claude process itself: every way of doing that (a hidden terminal,
`claude --bg`, `claude -p`) was tried and ended with two processes writing one
transcript, or with a session the panel would not list.

### The worktree metadata folder

Everything this extension and its skills keep about a worktree lives in one
folder inside git's own per-worktree metadata:

```
<repo>/.git/worktrees/<name>/worktree-watcher/
  claude-sessions          the /worktree-watcher skill's hook and script
  pull-request.json        this extension, after each poll
  watch-review-<n>.pid     a running watcher for pull request n, while it runs
```

Git deletes the directory with `git worktree remove`, never shows it in
`git status`, and cannot commit it, so there is nothing to ignore and nothing
to prune.

`pull-request.json` is what the last poll learned about the branch's pull
request, written for the `/worktree-watcher-watch-review` skill to read without
asking GitHub, and read back by the scanner so a window opens with its rows
filled rather than blank until the first poll returns:

```json
{
  "repository": "core-service",
  "branch": "fix/ABC-984-web-client-5xx",
  "url": "https://github.com/UpsideRealty/core-service/pull/469",
  "number": 469,
  "title": "Return 503 while the web client warms up",
  "state": "draft",
  "checks": "pending",
  "botThreads": 3,
  "bots": { "augmentcode[bot]": 3 },
  "fetchedAt": "2026-11-18T09:12:04Z"
}
```

Writes are atomic (temporary file, then rename) so a reader never sees half a
file, and skipped when nothing but `fetchedAt` changed, so the file's
modification time means the pull request moved. A branch whose pull request
disappears has its file removed on the next poll. The main checkout has none.

### Polling while the window is focused

The file only changes when a poll runs, so pull requests are polled whenever
**the panel is visible or the window is focused**, where everything else on the
row still waits for the panel. A session waiting on its worktree's file would
otherwise wake only when you clicked the Worktrees tab.

The worktree scan runs on the same terms, because the poll needs the branch
list and only a scan produces one: a focused window whose panel has never been
shown would otherwise poll nothing. The scan is a few milliseconds and its
watchers are non-recursive, so this costs little, and it means a branch switch
in a focused window is noticed too.

| Situation | Pull request poll |
|---|---|
| Worktrees panel visible | Immediately when shown, then every interval |
| Panel hidden, VS Code window focused | Every interval |
| Several windows | One request; the others read the shared cache |
| VS Code in the background | None, until it is focused again |

The shared cache keeps this to one request per interval across windows, as
before.

### Watching from the session: `/worktree-watcher-watch-review`

The Address button needs you to notice the badge. The second skill in
`skills/` removes that step for a session that is already running: after
raising a draft pull request from a worktree, run

```
/worktree-watcher-watch-review
```

in that session. It starts `scripts/watch-review.sh <n>` as a **background
task** and goes idle. The script reads the worktree's `pull-request.json` every
five seconds and exits the moment it records bot threads on pull request `n`;
that exit is what wakes
the session, which then runs `draft-to-ready --dry` and shows you its plan:
what each bot wants, what it would fix and how, what needs your call. Nothing
is changed until you ask for the full run. No tokens are spent while it waits, and the script never touches
GitHub: Worktree Watcher decides what a bot is, so the badge and the wake-up
always agree.

| The file says | The script prints | The session then |
|---|---|---|
| `botThreads > 0`, for pull request `n` | `bot-threads N n` | runs `/nc-create-pull-request:draft-to-ready n --dry` and presents the plan |
| `state` is `open` | `ready n` | says the pull request is already with its reviewers |
| `merged` or `closed` | that word and `n` | says so, stops |
| another pull request's number, missing, or `botThreads` is 0 | nothing yet | stays idle |
| the worktree's metadata is gone | `gone n` | says the worktree was removed |
| nothing for a day | `timeout n` | offers to watch again |
| another watcher holds `n` | `already-watching n <pid>` | offers to kill that pid and watch again |

**The number is the key.** The file describes whichever branch the worktree is
on, so after a branch switch it describes a different pull request; a watcher
ignores files for other numbers and waits for its own. Two pull requests in one
worktree are two watchers.

**One watcher per pull request.** A watcher holds `watch-review-<n>.pid`,
created exclusively (`noclobber`, the same exclusive-create idea as the shared
cache's locks) with its pid inside, and removes it on any exit the shell can
see: normal, HUP, INT or TERM. A second start finds the file and checks whether
its pid is alive **and running this script for this number** (`ps`), since a
pid left by a reboot can belong to anything; a live watcher wins and is named,
anything else is replaced. A window that is force-quit leaves a live orphan,
which is why the name includes the pid: the next session can offer to kill it,
and the script has already checked it is a watcher.

It is one-shot by design: if you go on to run `draft-to-ready` for real, its
own loop handles every later round of bot reviews. And because the file only moves when
the panel polls, a session wakes within one interval while VS Code is in use,
and not at all while it is in the background; the badge is the fallback for a
session that was closed.

### Why the review needs two sources

`reviewDecision` is the obvious field, and on its own it is wrong for half our
repositories. It is **not** "has anyone approved this": it is GitHub's verdict
relative to *required* reviewers, so a repository with no required-review rule
reports `null` however many approvals a pull request collects. A PR sitting there
approved reads as plain `open`.

So both are read, and `reviewDecision` wins where it exists:

| | `reviewDecision` | `latestReviews` | Row |
|---|---|---|---|
| Branch protection on | `REVIEW_REQUIRED` | — | `review required` |
| No required-review rule | `null` | one `APPROVED` | `approved` |
| Mixed opinions | `null` | `APPROVED` + `CHANGES_REQUESTED` | `changes requested` |

`latestReviews` is the most recent review *per reviewer*, so a dismissed or
superseded one does not linger. Among them, changes-requested beats approved —
the two coexist from different reviewers and the blocking one is the news.
`commented`, `dismissed` and `pending` carry no verdict at all, which matters
because bot reviewers comment constantly.

The review disappears from the row once a PR is merged or closed: the outcome is
settled, so how it got there is history and only costs space beside the branch
name. It costs no extra request — one more field on the existing query.

**Auth rides the `gh` CLI's own keyring token**, so there is nothing to configure
and no token stored in settings. If `gh` is missing or signed out the feature goes
quiet and the rest of the panel is unaffected.

**One request per poll, whatever the worktree count.** The query is a single
GraphQL call with one aliased search per repository and the worktree branches as
`head:` terms, which GitHub ORs within a query:

```graphql
r0: search(query: "is:pr repo:acme/widget-service head:chore/a head:chore/b", …)
r1: search(query: "is:pr repo:acme/api-gateway head:feature/c", …)
```

Measured on a real `~/Code`: 17 branches → 15 PRs in one ~3.8s call.

GitHub charges a GraphQL query for every node it *could* return, so each search
asks for two pull requests per branch, newest first, rather than a full page.
On 36 branches across 18 repositories that is 74 points of the 5,000-point
hourly allowance per poll; asking for 40 per search cost 742 and ran the
allowance out within the hour, which also starved the `gh` calls Claude
sessions make. A window coming back into view or focus resumes the poll
schedule, including any backoff after a failure, instead of polling at once.

Each repository is searched where its `origin` remote says it lives, read from
the main checkout's git config during the scan, under GitHub's name for it,
which need not match the folder. So repositories under `nc-helix`, or any other
owner, show their pull requests with nothing to configure. The organisation
setting only stands in for a repository whose `origin` is not on GitHub.
`worktreeWatcher.github.allowedOrganisations` narrows the lookups to the owners
listed; empty, the default, looks up every owner the remotes name.

Polling only runs while the panel is visible, backs off 4× (capped at 30 min) on
failure, and keeps the last good results rather than blanking on error. The branch
set is taken from each scan, so a refetch happens when worktrees change, not on a
timer alone.

| Setting | Default | |
|---|---|---|
| `worktreeWatcher.github.enabled` | `true` | Turn the feature off entirely. |
| `worktreeWatcher.github.organisation` | `acme` | Owner for a repository whose `origin` is not on GitHub. |
| `worktreeWatcher.github.allowedOrganisations` | `[]` | Owners whose pull requests are looked up; empty means all. |
| `worktreeWatcher.github.pollMinutes` | `5` | Minutes between polls. |
| `worktreeWatcher.reviewRequests.scope` | `personal` | `personal` names only you; `team` also matches any team you are in. |
| `worktreeWatcher.reviewRequests.excludeDrafts` | `true` | Leave out drafts. |
| `worktreeWatcher.reviewRequests.excludeReviewed` | `true` | Leave out ones you have already reviewed. |
| `worktreeWatcher.reviewRequests.botWorkspace` | `~/Code/dependabot` | Scratch directory for bot pull requests. |
| `worktreeWatcher.reviewRequests.sessionPrompt` | `Pull ${url} …` | Opening message for a started session. |

Branch and repository names are validated against `^[A-Za-z0-9._\-/]+$` before
going into the query — anything else is dropped rather than escaped, since a git
ref never legitimately contains characters that could break out of a GraphQL
string or a search qualifier.

## TeamCity build status

Off by default. When on, each row shows the rolled-up build status for its branch,
and hovering lists every build configuration with links into TeamCity:

```
feature/ABC-123-cleanup    #1302 open · REA / Build failed · waiting for you
```

### Setting it up

1. **Settings** — `worktreeWatcher.teamCity.url`, `.iapClientId`, `.iapClientSecret`
2. **Command palette** → **Worktrees: Connect to TeamCity…** — prompts for a
   TeamCity access token (Your Profile → Access Tokens), then opens the browser
   for Google sign-in
3. **Settings** — set `worktreeWatcher.teamCity.enabled` to `true`

Sign-in is **not** a button in the Settings screen: VS Code sanitises `command:`
links in setting descriptions, so one cannot work there. It lives in the command
palette and, once connected, in VS Code's **Accounts** menu, where you can also
sign out.

### The auth flow

TeamCity sits behind Google's Identity-Aware Proxy, so **every request carries two
credentials** — one for the proxy, one for TeamCity itself:

```
GET https://teamcity.example.com/app/rest/builds
  Proxy-Authorization: Bearer <google id_token>   ← satisfies IAP
  Authorization:       Bearer <teamcity token>    ← satisfies TeamCity
```

Obtaining the first one is the whole dance:

```
Connect to TeamCity…
  │
  ├─ prompt for TeamCity token ─────────────────► SecretStorage (OS keychain)
  │
  └─ getSession(createIfNone) ─► GoogleIapAuthProvider.createSession()
        │
        ├─ start loopback server on 127.0.0.1:8723-8726
        ├─ openExternal(accounts.google.com/o/oauth2/v2/auth
        │                 ?client_id&redirect_uri=http://localhost:<port>/
        │                 &scope=openid email&access_type=offline
        │                 &code_challenge=<S256>&state=<nonce>)
        │
        ├─ browser consent ─► redirect back with ?code&state
        ├─ verify state, shut the server down
        └─ POST oauth2.googleapis.com/token (code + verifier)
              └─► refresh_token ─────────────────► SecretStorage (OS keychain)

every request afterwards
  └─ POST oauth2.googleapis.com/token (grant_type=refresh_token)
        └─► id_token, cached in memory until 5 min before expiry
```

PKCE (`S256`) and a `state` nonce are used because the redirect is a loopback
listener anything local could reach. The `id_token` is never persisted — it is
minted from the refresh token on demand, so a stale one is never sent.

**The redirect URI must match a registered one exactly.** This client rejects
anything else with `redirect_uri_mismatch`, which means it is a *Web application*
client rather than a Desktop one — a Desktop client would accept any loopback port
under RFC 8252. So `http://localhost:<port>/` is required: `127.0.0.1` is a
different string, and the trailing slash matters. The ports 8723–8726 are not
arbitrary either; they are the registered set.

The server nonetheless *binds* `127.0.0.1` while the redirect says `localhost`.
That mismatch is deliberate — it is what terminal-project's `wsgiref` server does,
and it is the combination proven to work against this client.

### Where each secret lives

| | Where | Why |
|---|---|---|
| TeamCity access token | `SecretStorage` (OS keychain) | A bearer credential for the whole TeamCity API. |
| Google refresh token | `SecretStorage` (OS keychain) | Same — it mints identities indefinitely until revoked. |
| Google `id_token` | Memory only | Short-lived; re-minted per request, never written down. |
| IAP client id + secret | Settings | A desktop OAuth client's secret is **not** confidential (RFC 8252 §8.5) — an installed app cannot keep one. Security comes from PKCE plus the loopback redirect, not from hiding it. |

**Why not put the token in settings?** Not because of Settings Sync — that is
avoidable. VS Code excludes a setting from sync when it declares `ignoreSync`, or
a scope of `machine` (2) or `machine-overridable` (7):

```js
(property.ignoreSync || scope === 2 || scope === 7) && ignored.add(key)
```

The real reasons are that `settings.json` is plaintext on disk readable by any
process running as you, the Settings UI renders the value in the clear during any
screen share, and settings files get copied, backed up and pasted into issues.
`SecretStorage` is OS-keychain backed, so none of those apply.

The cost is that a token in the keychain cannot be inspected or hand-edited — which
is why rotating one is just re-running **Connect to TeamCity…**.

### Its own consent, deliberately

Credentials for this same TeamCity already exist on a developer machine — in
`~/.claude.json` for the TeamCity MCP server, and in terminal-project's
`teamcity.json`. This extension reads **neither**. Those layouts are undocumented
and would break silently, and sharing one grant across three apps makes it unclear
what revoking it actually revokes. terminal-project states the same rule for the
same reason.

### When it goes wrong

**Connect to TeamCity… verifies immediately.** It makes one `/app/rest/server`
call after storing the credentials and reports success or the exact failure, so a
bad token is caught at setup rather than silently producing empty rows later.

Failures name the layer that rejected, and 401s carry the response body — the two
layers are fixed in different places, and the body is what distinguishes them:

```
TeamCity rejected the request (401).
  www-authenticate: Basic realm="TeamCity", Bearer realm="TeamCity"
  body: Invalid authentication request or authentication scheme is not supported
```

That signature means the request **passed through IAP** and TeamCity itself
refused it — so the Google sign-in is fine and the TeamCity token is wrong.
An IAP refusal looks different: its body mentions Google sign-in, and the
`www-authenticate` challenge does not name a TeamCity realm.

Both appear in the **Worktree Watcher** output channel.

### Triggering a deploy

Worktree rows with builds get a **rocket** button on the right, and **Trigger
Deploy in TeamCity…** in the context menu. It queues the deploy chain for that
branch.

Which configuration it queues is a name match, in order, against the build
configurations in that branch's environment project:

```
1. "Terraform Apply + App Deploy"
2. "Start Deploy"
```

Projects genuinely differ, which is why it is a list rather than one name:

| Project | Entry point |
|---|---|
| Widget Service | `…_DevelopmentTerraformApply` — *Terraform Apply + App Deploy* |
| Platform | `…_DevelopmentApproveDeploy` — *Start Deploy* (no App Deploy variant) |

Configure with `worktreeWatcher.teamCity.deployBuildTypeNames`. **If nothing
matches, no button appears** rather than falling back — the neighbouring
configurations include `Rollback` and `Flyway`, and guessing at those would be
worse than doing nothing.

The confirmation is modal and names exactly what will happen:

```
Trigger a deploy?

Terraform Apply + App Deploy
Widget Service / Acme Development
branch: fix/ABC-456-firestore-blocking-future-timeout

[Trigger]  [Cancel]
```

This is the extension's **only write to TeamCity** — everything else is a read.
The button sits beside ones that merely open a window, so it cannot be a
single-click action.

#### Finding the project

The project comes from `buildType.projectId`, never from parsing the build type
id — `WidgetService_Development` and `TerraformApply` concatenate with no
separator, so the id cannot be split back apart.

A brand-new branch has no builds, so there are two sources, cheapest first:

1. **This branch's builds**, already fetched for the status column.
2. **The repository's main checkout**, queried on demand. Its branch has certainly
   built, and its builds name the same project.

So the button works on a branch that has never built. It only gives up when
nothing in the repository has ever built.

Configuration lookup uses `affectedProject:` rather than `project:`, because the
latter returns only direct children and the deploy configurations live in
environment sub-projects.

#### The environment guard

Every environment in a project tree uses the **same configuration names**:

```
WidgetService_Development   → "Terraform Apply + App Deploy"
WidgetService_Production    → "Terraform Apply + App Deploy"   ← same name
WidgetService_EuProduction  → "Terraform Apply + App Deploy"   ← same name
```

Widening the search to find branches without builds therefore made it possible to
queue a **production** deploy by name match. Candidates are restricted to
`worktreeWatcher.teamCity.deployEnvironment` (default `Development`) *before* the
name preference is applied, and there is a test asserting production is never
offered by default. Setting it empty removes the guard deliberately.

If several permitted environments still match, a QuickPick asks which — it never
picks silently.

### Two TeamCity facts that shape the code

**A branch is not one build.** One branch fans out across many configurations —
the monolith runs ~25 (unit-test batches A–F, lint, jars, a composite). Status is
rolled up from the *newest build per configuration*, worst first, so a failure
that was retried green no longer counts.

**Branch names collide across repositories.** Dependabot reuses identical branch
names everywhere, so a build counts only if its VCS root is this worktree's repo.
That root is requested in the same call, which avoids a repo→project mapping —
there is no rule to derive one: `report-service` builds under
`ReportService`, but `api-gateway` under `Gateway` and
`feed-importer` under `Importer`.

Matching is on a path boundary, so `api` does not match `api-gateway`.

### Is this worth it over GitHub checks?

Often not. TeamCity already reports into GitHub checks (`REA / Build`, via the
*NurtureCloud TeamCity App*), and the panel's GitHub integration surfaces that for
free with no auth. The direct integration earns its keep only for **branches with
no pull request**, and as the groundwork for triggering builds.

## Session activity

Each row shows what its most recent Claude session is doing:

```
chore/dependabot-config-compliance    #415 merged · idle
feature/ARC-123                       #501 open · running Bash
fix/ABC-456                           #502 open · waiting for you · AskUserQuestion
```

Read from the last entry of the session's transcript:

| Last transcript entry | Reads as |
|---|---|
| Assistant called a tool | `running Bash` |
| Assistant ran a command recognised as detekt, tests or a build | `running detekt`, `running tests`, `running build` |
| Assistant called a **blocking** tool | `waiting for you · AskUserQuestion` |
| Assistant finished its turn | `idle` |
| A tool result came back | `working` |
| You sent a prompt | `thinking` |

Nothing is inferred — no "probably stuck", no idle threshold. It reports the last
thing that happened and stops there.

**A command shows on the row of the worktree it runs in.** Sessions reach into
other worktrees (`cd ~/Code/upside.worktrees/feature/X && ./gradlew detekt`), and
the row worth marking is the one being linted, not the one the session started
in. Each transcript entry carries the session's directory and the command
carries any leading `cd` or `git -C`, so the command's directory is known; the
row for that worktree says `running detekt` whichever session is running it,
and the session's own row says plain `working` meanwhile. Once the command
finishes the tag goes with it: the row says `working`, then whatever comes next.
The three recognised kinds are the long ones you wait on; everything else stays
`running Bash`.

**A command started in the background counts as running until its notification
comes back.** Claude Code records a background command as a Bash call with
`run_in_background`, and its end as a later `<task-notification>` naming the
same tool-use id, whether it completed or was stopped. Claude Code has
recorded that notification as a user entry, an attachment and a queue
operation, so every entry kind is read for it. In between, the session
usually writes prose and goes idle, so the last entry alone would read `idle`
while a ten-minute build runs; the open background command wins instead, on
the row of the worktree it runs in. A question to you still comes first. A
command started further back than the 64KB tail reaches is not seen, and
reads as finished.

**Subagents are read from their own transcripts.** Claude Code writes each one
next to its session, in `<session-id>/subagents/agent-<id>.jsonl`. A subagent
counts as at work until its last entry is its closing message, or the session
receives its completion notice or hand-back, or it has written nothing for 30
minutes, which is how a crashed one stops counting. Its activity is read with
the same rules as a session's, so its row says `running detekt` on the worktree
its command `cd`s into, and a file it edits marks the worktree holding the
file. A session that ended its turn while agents it started are still at work
reads `2 agents working` rather than `idle`. The subagents folder is watched
like the session's own, so rows follow the agents as they go.

**`idle` is not a judgement about elapsed time.** It is the literal reading of a
transcript whose last entry is the assistant finishing its turn: nothing is
pending, the session is simply done until someone types again. That is why it is
worded differently from `waiting for you`, which is reserved for the one case
where something is genuinely outstanding on *your* side.

A tool call normally means the session is busy, which is why the default wording
is `running`. `AskUserQuestion` is the exception: the call is outstanding
*precisely because* it is waiting for an answer, so reporting it as running points
at the machine when the thing to look at is you. The set of blocking tools is one
constant in `domain/activity.ts`.

**No polling and no timers.** Transcripts are watched for content changes; a live
session appends roughly once every twelve seconds and nothing at all when idle, so
the panel does no work while nothing is happening. Only the last 64KB of a
transcript is read, so a 7MB one costs the same as a 100KB one — 14ms for a real
session.

The row shows the word only, never an elapsed time: nothing re-renders on a timer,
so a duration there would freeze and start lying. Exact timing lives in the
tooltip, which is built on hover and therefore accurate when read:

```
Activity
running Bash — 7:41:27 pm (3s ago)
```

Note this watches the same directories as the worktree scan, but for *content*
changes; the scan still ignores those, because a rescan walks the filesystem and
must not run on every transcript write.

| Setting | Default | |
|---|---|---|
| `worktreeWatcher.activity.enabled` | `true` | Turn the activity column off. |
| `worktreeWatcher.teamCity.enabled` | `false` | Show TeamCity build status. |
| `worktreeWatcher.teamCity.url` | `""` | e.g. `https://teamcity.example.com` |
| `worktreeWatcher.teamCity.iapClientId` | `""` | Google **desktop** OAuth client id. |
| `worktreeWatcher.teamCity.iapClientSecret` | `""` | Its secret — not confidential (RFC 8252 §8.5). |
| `worktreeWatcher.teamCity.pollMinutes` | `5` | Minutes between polls. |

### Why not a process watcher

Reading `ps`/`lsof` was tried and rejected. It cost 0.22s per poll against 0.004s,
only works on macOS, and could not reliably answer the one question that matters:
**which session a process belongs to**. A fresh (non-resumed) session exposes its
id in neither its command line, its environment, nor its open file handles — so
attribution fell back to guessing by directory, which is wrong exactly when several
sessions share one. Transcripts are named by session id, so the question never
arises. The only thing processes could add is liveness — whether a quiet session is
still running — which the panel does not currently need.

## Checking out review requests

The panel's title bar has **Check Out Review Requests…**: it lists every open
pull request in the organisation waiting on your review and creates worktrees
for the ones you tick.

```
Pull requests awaiting your review
Ticked items get a worktree under <repo>.worktrees/

 [x] CORE-558: extend agent VM lifecycle IAM   upside-ci-build-config #371 · nc-apark · opened today
 [x] Bump the kotlin group with 2 updates      nct-eventarc-outbox #116 · dependabot · 3 days old
 [ ] ALR-6762: Tune Cloud Task attempt delays  upside #20970 · augmentcode · opened today
     ⚠ upside is not cloned under the watched root
```

This is the inverse of everything else here. Elsewhere worktrees are known and
their pull requests are looked up; here the pull requests are known and the
worktrees do not exist yet.

**Not filtered by author.** Dependabot dominates a review queue by volume, but a
colleague's pull request needs a checkout for exactly the same reason, and
filtering to bots would hide the ones that matter most. The author is shown on
each row so the two are easy to tell apart.

**The count lives in the status bar** as `$(git-pull-request) 5 PRs awaiting
review`, carrying the same command as the title-bar button so either opens the
list. Hidden at zero.

Two earlier attempts were removed. A **numeric badge** reads as a worktree count
on a panel called Worktrees. `TreeView.description` says what it counts, but only
while you are looking at the panel — which is the wrong place for something worth
noticing when you are not. VS Code offers no way to put a number on a title-bar
button: a `navigation` item renders its static `package.json` icon and nothing
else, and the command `title` only ever appears as a tooltip.

**Clicking does not search.** The poll behind the status bar already holds the
answer, so the list opens from memory. It re-reads only when nothing has been
polled yet, when the last poll failed, or when the result is older than one poll
interval — a stale list could otherwise offer a worktree for a pull request that
has since merged.

> **Future work.** The poll stops when the Worktrees panel is hidden, so with the
> panel closed the status bar shows the last count seen rather than the current
> one. Clicking still re-reads, so acting on a stale number never acts on stale
> data. Polling while the window is open, regardless of the panel, would fix the
> display — and with the shared cache it would cost nothing extra.

**A codicon marks who opened it** — `$(robot)` against `$(account)`, taken from
GitHub typing the author as `Bot` rather than `User`. A bot login is otherwise
indistinguishable from a person's, and bot-versus-human is the first way anyone
sorts a review queue.

### Team requests, or only yours

GitHub draws a line the obvious query does not:

| Qualifier | Matches |
|---|---|
| `user-review-requested:@me` | pull requests naming **you** personally |
| `review-requested:@me` | those, **plus** any where a team you belong to was asked |

The gap is not marginal. Measured on this organisation: **33** against **5**, with
**28 of the 33** requested from a single broad `cloud-services` team. A list where
six rows in seven are someone else's problem is a list nobody reads, so the default
is the personal form and `worktreeWatcher.reviewRequests.scope` opens it up.

### Two filters that look redundant

| Setting | Default | |
|---|---|---|
| `reviewRequests.excludeDrafts` | `true` | adds `draft:false` |
| `reviewRequests.excludeReviewed` | `true` | adds `-reviewed-by:@me` |

The second changes almost nothing on its own, and that is expected: submitting a
review **clears your pending request**, so the two sets barely overlap — measured
here, they do not overlap at all. It earns its place in the one case where they
do, a review **re-requested** after you had already looked, which is otherwise
indistinguishable from a fresh one.

### Creating the worktree

Two git steps, both needed:

```
git fetch origin <branch>
git worktree add --track -b <branch> <repo>.worktrees/<branch> origin/<branch>
```

The fetch is not optional. A plain clone only has remote-tracking refs for
branches that existed when it was cloned, so a branch opened since then is not
there at all and `worktree add` fails on an unknown ref. The `--track -b` form
then creates the local branch and sets its upstream together, leaving the
worktree ready to push from.

If a local branch of that name already exists — left behind by a worktree since
removed — that fails, and it falls back to checking the existing branch out. If
the branch is checked out in *another* worktree, git refuses and that is reported
rather than worked around.

Branch names are used verbatim, so `dependabot/gradle/org.flywaydb-11.1.0` nests
three directories deep. The convention places no meaning on depth, and flattening
the separators would collide two branches differing only in where their slashes
fall.

### Two buttons on every row

The list is built with `createQuickPick` rather than `showQuickPick`, because
item buttons are only rendered by the former. The row itself cannot carry these
actions — with `canSelectMany`, clicking a row toggles its checkbox — so they are
icons on the right:

| | | |
|---|---|---|
| `$(link-external)` | every row | Open the pull request on GitHub |
| `$(comment-discussion)` / `$(add)` | bot rows only | Resume a session in the bot workspace, or start one |

The second has three cases, decided per pull request before the list is shown:

| | Icon | What happens |
|---|---|---|
| It has a session | `$(comment-discussion)`, tinted | Open VS Code on the workspace and focus that conversation |
| It has none | `$(add)`, plain | Open VS Code on the workspace and start one, seeded with the pull request |
| The workspace is missing | — | Created first; the other two then proceed |

**Never a terminal.** Both paths go through Claude Code's own
`claude-vscode.primaryEditor.open`, which takes `(sessionId, initialPrompt)`:
with an id it resumes, with no id and a prompt it starts a new conversation
already seeded. That second argument had been sitting unused. When a prompt
was typed in, the open is followed by `claude-vscode.focus` once the revealed
tab is the active one, so the cursor is in the input and Enter is the only key
needed. That command does not take a session: it goes to Claude Code's current
chat surface, which lags the reveal, so firing it early, or on a plain open
with nothing typed, puts the cursor in some other chat tab's input, which shows
as the focus ring jumping between tabs. Nothing can press Enter for you: the panel has no supported
way to send a prompt on another extension's behalf, and the alternatives tried
(a hidden terminal, `claude --bg`, `claude -p`) all ended with two processes
writing one transcript.

**Which session belongs to which pull request** is answered by the seed prompt.
A new conversation opens with the pull request's URL in its first message, and
that URL is the marker a later visit matches on:

```
Pull https://github.com/acme/widget-service/pull/627 (widget-service, branch
dependabot/gradle/org.flywaydb-11.1.0) following the worktree conventions.
```

`worktreeWatcher.reviewRequests.sessionPrompt` is the template, substituting
`${url}`, `${repository}`, `${branch}`, `${number}` and `${title}`. A template
that leaves `${url}` out gets it appended:

```
Pull this branch following the worktree conventions.
  → Pull this branch following the worktree conventions. — https://github.com/…/627
```

That is not tidiness. The URL is what makes the session findable next time, so
dropping it would turn every subsequent visit into case two and quietly start a
second conversation for the same pull request. Changing the wording should not
be able to break that.

The URL, not the branch. Dependabot opens identically named branches in every
repository it touches, so a branch would match the wrong repository's session —
the same collision `buildBelongsTo` guards against for CI.

Only the first 64KB of each transcript is read, since a seeded marker is in the
opening message, and each transcript is read once and checked against every
pull request rather than once per pull request.

Sessions that predate this feature match nothing and show as case two, because
they were never seeded with a URL. The only difference from a worktree row is
where the sessions come from. A worktree keeps them in a git sidecar; a plain directory has nowhere to
put one, so they are read from Claude Code's own layout instead — every
transcript for a directory already lives in that directory's project folder, so
there is no second copy of the same fact to keep in step.

`worktreeWatcher.reviewRequests.botWorkspace` (default `~/Code/dependabot`) is
created if missing. It is deliberately a scratch directory rather than a
checkout: a dependency bump is a thing to judge, and the repository it belongs to
is reached with a worktree *from* there. That is also why the button is only on
bot rows — a colleague's pull request belongs in its own repository's worktree,
not a shared scratch folder.

Starting a session uses the CLI in a terminal, not the `claude-vscode` command.
That command resumes a session **by id**, and a session that does not exist yet
has no id to resume — nothing hands one back either.

### What it will not do

| | |
|---|---|
| Clone a missing repository | Only `<root>/<repo>` is supported; anything else reads as not cloned |
| Recreate an existing worktree | Listed, but unticked |
| Run in parallel | `git worktree add` writes to the shared `.git/worktrees` admin directory |
| Poll in the background | It runs on click. A review queue that refreshed itself would be a notification, which this panel is not |

A pull request whose repository is not cloned still appears, held back by its
warning — "why is that one missing" is a worse question to leave the reader with
than one unticked row.

## Several windows, one set of requests

With several VS Code windows open, each one showing the panel would otherwise
poll GitHub and TeamCity for the same `~/Code` tree — three windows, three times
the traffic, for identical answers. Instead every window shares one cache in
`~/.local/state/worktree-watcher/cache/`, and the rules for using it are:

| Situation | What the window does |
|---|---|
| Data younger than the poll interval | Uses it — whichever window fetched it |
| Stale, and **this window is focused** | Fetches, and publishes for the others |
| Stale, window in the background | Keeps showing it, up to 6× the interval |
| Past that ceiling, in the background | Catches up by fetching |
| Nothing cached at all | Fetches, focused or not, so a new window is never empty |
| Another window is already fetching it | Waits for that result instead of repeating the request |

So the network is spent by the window you are using, and the others repaint the
moment it publishes: each window watches the cache directory, and ignores its
own writes. Gaining focus refreshes immediately, so a window you switch to never
shows data older than one interval.

**Measured:** three windows asking four times between them made one GitHub call,
the background windows answering in 1ms. Three windows cold-starting at the same
instant — what a VS Code restart does — also made one.

### Why it cannot show wrong data

- **Every failure degrades to the old behaviour.** An unreadable cache reads as
  empty, a lock that cannot be taken for any reason but contention counts as
  taken, a failed write is dropped. Each ends with the window fetching for
  itself — never with it serving something it should not.
- **Failures are never cached**, so each window's backoff and error reporting
  work exactly as before. And since only the focused window retries stale data,
  a GitHub outage is not retried by every window in parallel.
- **Writes are atomic** — temporary file, then `rename` — so no reader sees half
  a file. Stored entries carry their full key and are ignored if it does not
  match.
- **Keys name everything the answer depends on**: the organisation, the branch
  set, the filters, the TeamCity URL. Windows share an entry only when they asked
  the same question; a window watching a different root gets its own.
- **A window that died holding a lock** does not block the rest: locks expire
  after 60s, and a waiter gives up after 35s — longer than any request timeout,
  so a slow peer is waited for and a dead one is not.

Clicking **Check Out Review Requests…** always goes through these rules rather
than trusting what the window last saw. A background window may be showing an
older result from the cache; judging its age by when the *window* last polled
would pass it off as new.

The one deliberate trade: a window on another monitor that you are not using can
show data up to six intervals old — half an hour at the default five minutes.
Focus it and it is current.

## Removing a worktree

Right-click a worktree → **Remove Worktree…**. Deliberately **not** an inline icon:
a destructive action should not sit one misclick from the everyday ones.

The confirmation carries the facts rather than asking a generic question, because
what matters differs per worktree:

```
Remove worktree “chore/dependabot-config-compliance”?

~/Code/widget-service.worktrees/chore/dependabot-config-compliance
PR #415 merged · working tree clean

[Remove]  [Remove and Delete Branch]  [Cancel]
```

What git does on its own decides what this has to add:

| Situation | git | so we |
|---|---|---|
| Uncommitted / untracked files | **refuses** | surface it and ask again before `--force` |
| Unpushed commits | **removes silently** | warn: the branch keeps them, nothing else does |
| The branch | **always survives** | offer to delete it, when safe |

`--force` is never passed implicitly — git's refusal *is* the safety net, so it is
shown ("3 file(s) would be discarded permanently") and confirmed separately.

**Remove and Delete Branch** only appears when the PR is merged and nothing is
unpushed. Deletion uses `git branch -d`, which refuses an unmerged branch; since
squash-merged PRs look unmerged to git, that refusal is surfaced with an
explanation rather than silently forced.

The Claude session sidecar needs no cleanup — `git worktree remove` deletes
`.git/worktrees/<name>/` along with it.

## Cleaning up idle worktrees

Worktrees accumulate. The **Clean Up Idle Worktrees…** button on a repository row
finds the ones that have gone quiet and removes the ones you tick:

```
Idle worktrees in upside
Idle for 14 days or more — ticked items will be removed

 [x] CONN-580-queues        2 months idle
 [x] CONN-508               2 months idle
 [ ] CONN-725               44 days idle    1 uncommitted change — git will refuse
 [x] CONN-756               37 days idle
```

### What "idle" measures

The **more recent** of two signals: the last commit on the branch, and the
worktree directory's mtime.

Taking the newer of the two is the conservative direction. Each signal misses a
different kind of work — committing need not touch the directory's mtime, and
editing files without committing does not move `HEAD` — so a worktree counts as
active if *either* says so. A branch untouched for 90 days that you edited this
morning does not appear.

A worktree whose age cannot be read is skipped entirely. An unknown age is not an
old age, and guessing in a delete flow is how you lose work.

These signals are read on click, never during a scan: it is a git call and a stat
per worktree, which is unnoticeable once and ruinous on a watcher that rescans
whenever the tree changes.

### Why only some boxes start ticked

Only worktrees that are **clean and fully pushed** are pre-selected. Anything
holding uncommitted changes or unpushed commits is listed with the reason but
left unticked, so removing it is a deliberate act rather than the default.

Dirty worktrees are shown rather than hidden — they are usually the ones you most
want to know about — but this flow will not force past git's refusal. That stays
with **Remove Worktree…**, which names the file count before discarding anything.

### What it will not do

| | |
|---|---|
| Force past a dirty worktree | Reported as skipped; use the per-item flow |
| Delete branches | Never — the stated guarantee of the confirmation |
| Remove the main checkout | Not a worktree, never a candidate |
| Run removals in parallel | `git worktree remove` writes to the shared `.git/worktrees` admin directory, so they would race |

Partial failure is reported honestly — "Removed 7 worktrees; 2 could not be
removed", with **Show Details** naming each one. A bulk action that quietly
skipped things would leave you believing the tree is cleaner than it is.

## Architecture

Ports and adapters, so the interesting logic runs under plain `node --test` with no VS
Code host.

```
src/
├── domain/           model.ts, display.ts       pure rules — no vscode, no fs
├── application/      ports.ts, worktreeStore.ts orchestration — depends only on ports
├── infrastructure/   fsWorktreeScanner.ts       node:fs only (so: testable)
│                     vscodeDirectoryWatcher.ts  ┐
│                     vscodeSettings.ts          ├ the only files importing vscode
│                     outputLogger.ts            ┘
├── presentation/     worktreeTreeProvider.ts    domain → TreeItem mapping
│   (github)      pullRequestStore + ghPullRequestSource
│   (teamcity)    buildStore + teamCityBuildSource + iapAuthProvider
│   (activity)    activityStore + transcriptActivityReader
└── extension.ts      composition root — the only file that knows every layer
```

Dependencies point inward: `presentation → application → domain`, with
`infrastructure` implementing the ports the application declares. Swapping the
filesystem scanner for a `git worktree list` one, or the tree for a webview, touches one
file each.

`npm test` covers the domain rules and runs the real scanner against a temp fixture
reproducing every awkward case above — 26 tests, no VS Code required.

## Watching, without watching everything

A recursive watch on `~/Code` would mean watching every file in every checked-out
repository, and watchers outside the workspace ignore `files.watcherExclude`, so there
would be no way to trim it back.

Instead the scanner reports the directories that actually define the structure, and each
is watched **non-recursively** — a `RelativePattern` whose pattern has no `**` matches
only direct children:

- `~/Code` — a new `*.worktrees` container appearing
- each `*.worktrees` and prefix directory — worktrees added or removed
- each repo's git admin dir — `HEAD` changes, i.e. branch switches

On a real `~/Code` that is ~64 watch paths for 24 worktrees, and a full rescan takes
~30ms. Events are debounced 400ms, since git operations arrive in bursts.

## The `/worktree-watcher` Claude skill

`skills/worktree-watcher/` holds a Claude Code skill that creates worktrees under this same convention
and records the session that asked for it:

```
/worktree-watcher widget-service ARC-123-add-thing
```

It fetches origin, branches from `origin/main`, and records the session in two places:

| Where | Purpose |
|---|---|
| `.git/worktrees/<name>/worktree-watcher/claude-sessions` | Live link, read by this extension. The `worktree-watcher/` folder is where everything this extension and its skills keep per worktree goes; git removes it with the worktree. Older worktrees have the file one level up until the hook next runs there, and the scanner reads either. |
| `~/.local/state/worktree-watcher/worktrees.jsonl` | Append-only history. |

The sidecar lives in git's **admin directory**, which is not tracked content — it
cannot be committed or pushed and needs no gitignore entry. `git worktree remove`
deletes it along with the worktree, so the link never goes stale.

### Many sessions per worktree

The usual case: you create a worktree today and return tomorrow in a new session. The
sidecar is therefore **append-only**, one record per line:

```
a88704ad-2961-4b2a-9220-26ee816b5e95 2026-09-12T07:07:45Z
3f19c204-8d51-4e2a-91bb-77c0e4a1b9de 2026-09-13T22:14:02Z
```

A comma-separated list would need read-modify-write, which loses an entry when two
sessions start concurrently; a short `>>` append does not. The legacy single-id file
parses identically under the same line reader, so there is no migration.

`skills/worktree-watcher/hooks/session-start.sh` is a `SessionStart` hook that appends the current
session whenever a session starts **anywhere inside** a worktree — without it only
the creating session is ever recorded. It reads `session_id` from the hook payload
rather than the environment, exits early (~9ms) when the cwd is not in a worktree,
and never duplicates a session on resume.

`skills/worktree-watcher/hooks/worktree-added.py` is a `PostToolUse` hook on Bash
that catches worktrees made without the skill. When a command runs a plain
`git worktree add` into a `.worktrees/` folder, following `cd` and `git -C`, it
records the session in the new worktree. Subagents report their parent's session,
so a worktree a background agent makes is recorded against the session you would
filter by. The skill's own command never matches, since its `git worktree add`
runs inside the script, and a session already in the file is never added twice.

Worktrees with a session show a purple branch icon and gain two actions. With more
than one session each prompts with a QuickPick, newest first.

**Open Claude Session** (inline, primary) opens the conversation in the Claude Code
extension's own sidebar, not a terminal.

**Resume Claude Session in Terminal** is the CLI fallback — `claude --resume <id>`
in a terminal rooted at the worktree.

### How opening a session works

The Claude Code extension (v2.1.220) registers a URI handler whose `/open` path
forwards to a command:

```js
case "/open": {
  let session = query.get("session"), prompt = query.get("prompt")
  executeCommand("claude-vscode.primaryEditor.open", session, prompt)
}
```

So from **outside** VS Code, on macOS:

```bash
open "vscode://Anthropic.claude-code/open?session=<id>"
```

(note the capital `A` — that is the real publisher id; `code --open-url` does not
exist in current builds, so `open` is the route.)

From **inside** an extension the URI is unnecessary — call the command directly.
That is what this panel does when the worktree is already open in the window.

When it is not, the URI would be the obvious approach and is the wrong one: VS Code
delivers a URI to whichever window is *active*, so it races with the new window
taking focus.

Instead the request is parked at
`~/.local/state/worktree-watcher/pending-session.json`, the folder is opened, and
whichever window lands on it claims the request as it activates. Three details make
that reliable:

- **A file, not `globalState`.** A Memento is cached per window and its cross-window
  visibility is not a documented guarantee, so a brand-new window reading a
  just-written value is a gamble. A file is immediately visible, survives the
  writing window closing, and can be inspected when something goes wrong.
- **The claim renames before acting**, so two windows opening the same folder
  cannot both fire.
- **It waits for Claude Code.** Both extensions activate on `onStartupFinished`, so
  in a fresh window the command usually does not exist yet. The request is held
  (polling for up to 30s) rather than dropped; only if Claude Code never appears
  does it fall back to offering the terminal.

Requests expire after two minutes so a window opened much later never fires a stale
session — see `domain/handoff.ts`.

"Open in this window" means the session's folder is one of this window's
folders, exactly. A window on a parent folder does not count: Claude Code lists
a window's sessions from that window's own folder, so a session that ran in a
subfolder cannot be opened from the parent, and the request is handed to a
window on the subfolder instead.

Known limitation: if the worktree is already open in a *different* window,
`vscode.openFolder` opens a second window on it. The extension API cannot focus
another existing window; only the `code <path>` CLI can.

### Mapping a session back to its directory

Do not reverse the `~/.claude/projects/` slug — it is lossy, since `/` and `.` both
become `-`. The transcript records the real path:

```json
{ "cwd": "/Users/…/repo.worktrees/chore/thing", "gitBranch": "chore/thing" }
```

### Not every recorded session is resumable

A session id firing `SessionStart` does **not** guarantee a resumable conversation —
some sessions start and never write a transcript, and `claude --resume` on one of
those fails. Observed in practice: ~3% of session-env entries have no transcript.

The hook cannot tell at write time (the transcript does not exist yet), so
`ClaudeTranscriptVerifier` filters on read, checking for
`~/.claude/projects/<cwd with / and . as ->/<id>.jsonl`. Dead entries disappear
without rewriting any sidecar, and a session becomes visible once it writes its
transcript.

That path is an internal Claude Code convention, not a documented contract, which is
why it sits behind the `SessionVerifier` port — one file to change if it moves. The
adapter is deliberately conservative: a session is dropped only when the project
directory exists and its transcript does not. Missing projects directory, missing
project directory, or an unreadable one all mean "show everything" rather than
"hide everything".

### Installing the skill and hook

```bash
ln -sfn ~/Code/vs-code-extensions/panels/worktree-watcher/skills/worktree-watcher ~/.claude/skills/worktree-watcher
ln -sfn ~/Code/vs-code-extensions/panels/worktree-watcher/skills/worktree-watcher-watch-review ~/.claude/skills/worktree-watcher-watch-review
```

Then add to `~/.claude/settings.json` — a pointer only, so the implementation stays
version-controlled here:

```json
"SessionStart": [
  { "hooks": [{ "type": "command", "async": true, "timeout": 10,
                "command": "~/.claude/skills/worktree-watcher/hooks/session-start.sh" }] }
],
"PostToolUse": [
  { "matcher": "Bash",
    "hooks": [{ "type": "command", "timeout": 10,
                "command": "~/.claude/skills/worktree-watcher/hooks/worktree-added.py" }] }
]
```

`CLAUDE_CODE_SESSION_ID` is not a documented public contract. If it is ever unset the
script warns and creates the worktree anyway — worktree creation never depends on it.

## Install

```bash
npm install
npm run install-local
```

Reload the window. Or press <kbd>F5</kbd> to run it in an Extension Development Host.

Lost the panel? <kbd>⌘⇧P</kbd> → `Focus on Worktrees View`.

## Settings

| Setting | Default | |
|---|---|---|
| `worktreeWatcher.rootPath` | `~/Code` | Directory to watch. Supports `~`, `${userHome}`, `${workspaceFolder}`. |
| `worktreeWatcher.maxDepth` | `4` | Search depth inside each `.worktrees` directory. |
| `worktreeWatcher.showEmptyRepositories` | `false` | Show repos whose `.worktrees` is empty. |
| `worktreeWatcher.sessionTitleLength` | `28` | Session title characters before the branch; `0` hides it. |
| `worktreeWatcher.cleanUp.staleDays` | `14` | Idle days before clean-up offers a worktree. |

`rootPath` is `machine-overridable` so Settings Sync does not push a machine-specific
absolute path to your other machines.

## Actions

**Repository rows** have an inline **Open in New Window** that opens the
`<repo>.worktrees/` container — one window holding every worktree for that repo —
and **Clean Up Idle Worktrees…**.

**Worktree rows** keep their inline icons for the actions worth a single click:
**Open Claude Session**, **Open Pull Request** when there is one, **Address Bot
Comments** on a draft with any, and **Trigger Deploy** when TeamCity is on.
Everything else is one right-click away — **Open in New Window**, **Add Folder to
Workspace**, **Reveal in Finder**, **Copy Path**, **Open Build in TeamCity**,
**Resume Claude Session in Terminal**, **Copy Claude Session ID**, and **Remove
Worktree…**.

Opening a worktree in a new window is deliberately *not* inline. Rows already
carry a lot — branch, PR, review, build, activity — and an icon earns its place
by being the thing you reach for most, which for a worktree is its Claude session,
not another window.

## Next steps this is built for

- Dirty/ahead/behind status per worktree — add a port, implement it with `git status
  --porcelain`, widen `Worktree`. No change to the tree or the watcher.
- Stale-worktree pruning — the scanner already distinguishes empty prefix dirs.
- Grouping by branch prefix instead of repository — `domain/display.ts` only.
