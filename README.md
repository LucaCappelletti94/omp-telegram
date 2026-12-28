# omp-telegram

[![CI](https://github.com/LucaCappelletti94/omp-telegram/actions/workflows/ci.yml/badge.svg)](https://github.com/LucaCappelletti94/omp-telegram/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/LucaCappelletti94/omp-telegram/graph/badge.svg)](https://codecov.io/gh/LucaCappelletti94/omp-telegram)
[![License](https://img.shields.io/github/license/LucaCappelletti94/omp-telegram)](https://github.com/LucaCappelletti94/omp-telegram/blob/main/LICENSE)

Telegram notifications and remote control for [Oh My Pi](https://github.com/can1357/oh-my-pi) sessions. Turn ends arrive as a short agent-written summary with an urgency light and optional tappable choices whose label starts the next turn; every choice carries a line saying what it does. `ask` questions appear at the terminal and on Telegram at once, and the first answer wins.

Parallel sessions share one bot. Every message opens with the session's badge and then its task, model, and tmux `session:window.pane` when attached, so a phone notification identifies itself and keeps replies routed. The session's own agent chooses the badge: an emoji, a code of 1 to 6 capitals or digits naming the phase or key aspect of the work (`R89`, `FREEZE`), and a label. Emoji and code are each unique among live sessions, and a session is asked every turn until it has both. The omp session is renamed to `emoji CODE: label`, omp's own title card form, so the tmux window label, which shows only about a dozen characters, opens with the code, and the terminal title and omp's resume list show the same badge as Telegram.

## Setup

Use `omp 18.18.3` or newer, the minimum `engines.omp` in `package.json` records. Create a bot with [@BotFather](https://t.me/BotFather), then run the setup.

```
git clone https://github.com/LucaCappelletti94/omp-telegram
cd omp-telegram
node setup.mjs
```

It validates the token, then waits for a direct private message to the bot; the pairing binds one direct chat, so a group message does not work. It writes `~/.omp/agent/notify-telegram.json`. List the checkout in `~/.omp/agent/config.yml` and restart omp:

```yaml
extensions:
  - ~/path/to/omp-telegram
```

JSON config (`~/.omp/agent/notify-telegram.json`):

- `quietSeconds` (default 45): turn-end notices arrive without sound while you are typing at the terminal.
- `notifyOnTurnEnd: false`: disables turn-end notices.
- `streamDrafts: false`: turns off live draft streaming.
- `pinnedDashboard: true`: a pinned message showing every live session, rewritten in place at most every `dashboardSeconds` (default 30) when the text changed. Failed pin attempts retry without reposting the board.
- `userName`: what `ask` options call you, as in "Luca will review the diff". Learned from your Telegram first name on your first message or button press, and a name written here by hand is kept.
- `updates` (default `"ask"`): once a day the session holding the Telegram connection compares this clone with the newest `vX.Y.Z` tag on its `origin`. A clone behind it, on `main` or detached at an older release, gets a silent card listing the new commits with Update, Later, Skip this release and Stop checking. Update moves the clone only when its tracked files are clean and the installed omp meets the release's `engines.omp`, and sessions restart onto the release as they go idle. `"off"` stops the checks.
- `github.ownOwners` is a string array of repository owners treated as your own, alongside the authenticated `gh` login. Other repositories carry `SHARED REPO` on proposal cards.
- `github.coverageRequired` (default `["connetto-rs/connetto-rs"]`) is a string array of `owner/name` repositories whose commits need a `coverage_check` result before `notify_push` and `notify_pr` propose them. Elsewhere coverage is left to CI. An empty array requires it nowhere.
- `tts` is `{ "url", "voice" }` of an OpenAI-compatible speech server, and voice notes are off without it. `node setup.mjs --tts` runs Gradium's [Phonon](https://github.com/gradium-ai/xn-ptts) server in Docker on `127.0.0.1:8880` as the `omp-telegram-tts.service` user unit and writes the `url`. `voice` names one of its voices, `default` when unset.
- `stt` is `{ "url", "model" }` of an OpenAI-compatible transcription server, and voice notes you send arrive as audio files without it. `node setup.mjs --stt` runs Fermion Research's [Phonon-2.5](https://huggingface.co/FermionResearch/Phonon-2.5), which understands 25 languages, in Docker on `127.0.0.1:8890` as the `omp-telegram-stt.service` user unit and writes both.

Setting `completion.notify` and `ask.notify` to `"off"` in `config.yml` stops omp's bell from flagging tmux windows. Edits apply to running sessions within about fifteen seconds, so no restart is needed.

## Answering

- Tap a button, reply to a session's message, or send a bare message to the last session that notified you; while a question is open, any text to that session answers it.
- Every message a session sends in a turn replies to your last message, file or tapped card that reached its agent in that turn, so each answer sits under what it answers. A turn started at the terminal or by an automatic wake replies to nothing.
- Photos reach the agent as images; voice notes, audio files, and documents are saved to disk and handed over as file paths.
- Files are named `<UTC stamp>__<kind>__<session>__<original name>`, incoming ones carrying the Telegram update id; a photo repeats the name in its caption because Telegram drops photo filenames.
- The chat shows a typing status while the session works your answer and an upload status while a file goes up. Delivered messages get a thumbs-up reaction. An open question stays open, buttons and pin included, until you answer it or a newer question replaces it, so a turn woken by a lease grant, a pull request or another session leaves it standing. Red statuses are unpinned when answered, superseded, or closed, with failed cleanup retried across session restarts, and `/hidequestions` clears open question buttons.
- Unroutable messages are refused with an explanation; presses on settled questions get a closure notice.
- Question text renders a Markdown subset: code, fences, bold, italic, strikethrough, spoilers, quotes, links. An `owner/repo#N` reference outside code becomes a link to that issue or pull request.
- Question options and turn-end buttons name who acts, "Agent will …" or your name, and one saying I, me, you, your, we or us is refused, because a tapped option reads as your own reply and a pronoun there could mean either side.
- Text meant to be pasted elsewhere arrives as its own message ending in one fenced block holding it verbatim; payloads too large for one message are refused rather than cut and go as a file.
- `notify_replies` merges review replies across sessions and sends the whole set as one Markdown document, retaining drafts for seven days after their last change.
- `notify_review` saves a verdict and required changes in ignored `reviews/pr-N.md` files and delivers each review as a copyable `md` block or a document.
- Agents use `notify_message` to list their sent message IDs, edit text or file captions, and delete messages. Edits keep the session head and buttons. Active `ask` messages must be answered or cancelled before editing or deletion.
- `notify_pr` sends a vetted PR proposal with its pushed commit, template, labels and prepared creation link. Open the PR rechecks the head, opens the stored text and watches the result. Not yet declines, and an oversized body arrives as a Markdown document. On your own repositories, opening the PR also approves its merge when green, pinned to the proposed head. The card says so and has a button that turns it off, and an agent can start it off with `mergeWhenGreen: false`. On a shared repository `mergeWhenGreen` is off unless the agent sets it, and the merge request it files needs its own tap. The card warns when the head adds a Cargo git dependency on a feature branch.
- `approval` files a non-blocking request for a commit, a merge or a decision. An approved merge squashes the exact approved head once every check is green, Codecov's patch status included when the head's CI uploaded coverage, and the PR is mergeable. A stacked PR also waits until the PRs below it have merged. When only drafts are below, it lands by fast-forwarding the branch it targets, which keeps its commits unsquashed. A head that adds a Cargo git dependency on a branch other than its repository's default is held, and the card names the dependency. An unresolved review thread holds the merge, and the card and the requesting session get its link. A moved head voids the approval.
- With the pinned board on, every pending request of every session sits at its head as one paged list. A tap approves a commit, push or merge whose line shows all of it, and opens the full card for the rest. `/night`, or the Night batch button from your usual offline hour, asks every session for its overnight requests and sends them as one card.
- `coverage_check` runs the repository's coverage (`cargo llvm-cov` over every workspace member with the features CI's coverage commands enable, through nextest when they use it, or a `coverage` script writing `coverage/lcov.info`) for the worktree's commit and estimates the patch coverage Codecov will report against its target. It lists changed Rust source files missing from the report. In a repository listed under `github.coverageRequired`, `notify_push` and `notify_pr` refuse a commit without that result, except when the push only merges or rebases onto the default branch and leaves the branch's own changes as they were, or when a Cargo repository's diff changes no `.rs` file. Their cards then say that coverage is left to CI, as they do in a repository off the list whose coverage Codecov reports.
- `notify_push` proposes the recorded commit of a named branch in a named worktree, listing the commits it adds and, for a force push, the commits it removes. It refuses the remote default branch and pushes that add no commits. Push rechecks the remote and uses a lease for force pushes. Not yet declines.
- `notify_session` proposes a fresh session in an existing directory or a new worktree. Launch opens the prompt in the requester's `tmux` session, and Not yet declines.
- `notify_issue` validates repository templates, form fields and labels, then sends a prepared issue link and copyable draft for you to open.
- While a turn runs, the answer streams into an ephemeral draft bubble with the same head and the tool activity.
- With `tts` set, `/listen` sent as a reply reads that message aloud as a voice note and sent bare reads the newest session message, a 🔊 Listen button sits under long session messages, and `/voice on` has every session message also arrive as a voice note until `/voice off`. Agents send voice notes of their own with `notify_voice`. Code blocks are skipped, links read as their label and URLs as their host, and text longer than a voice note goes out as numbered parts.
- With `stt` set, a voice note you send reaches the session as the text it was heard to say, routed like a typed message, so it can answer an open question or a card, and the bot replies under it with that text.
- `/stop` aborts the running turn: sent bare it reaches the one session mid-turn and offers a button per session when several are, sent as a reply it stops the session that message belongs to.
- Turn-end summaries report tokens and cost per model, with green summaries offering close-only and close-and-clear actions for the session and its tmux pane. Clearing removes that session's tracked messages and uniquely routed user messages, leaving other sessions and shared messages alone. Telegram's [48-hour deletion limit](https://core.telegram.org/bots/api/methods/deletemessage.md) applies, and anything left behind is reported.
- Close actions appear only on a green turn end that waits on nothing and offers nothing. Every green status lists the work left that the session would do itself in `remaining`, each entry written as the agent's own next action beginning with `Agent` in at most 60 characters, and on a turn end that waits on nothing each entry becomes one button with that label. An entry that names a session or the user is refused, and so is a summary that names its own session, which the message head already shows. A turn end that waits on anything offers none of them. A turn that ends while one of the session's background jobs still runs is reported at once and says the session waits on that job, and one that ends with a heavy command queued for a resource lease names the lease and says the grant wakes the session. A turn end that waits on an unfinished session, upstream sessions it launched included, an open pull request the session watches, or a launch card still open to a tap names them in a closing "Still waiting on" line. An upstream session never waits on the session that launched it. Once everything a waiting session named has ended without waking it, as when its launch card is cancelled, it is woken within 30 seconds so its next turn end decides again. A green turn end that asks a question or carries options waits on the reply, and an orange status without a `question` or a choice of its own options is refused. None of these offers close actions.
- The tmux pane option `@omp_state` carries the state omp-tmux colours its bar with, `urgent` for a turn end recorded red, `reply` for a turn end that wants a reply, asks a question or offers a choice, `sleeping` for a turn end that waits on a background job or a queued resource lease, `upstream` for one that waits only on an unfinished session, an open watched pull request or an open launch card, `done` for a turn end with nothing to wait on, and `crashed` on the pane of a dead session while its Restore card is open. A session clears the option when it starts, takes input, or shuts down, and a crash clears it when the card is dismissed, the session comes back, or its record expires, only while the pane still reads `crashed`. Outside tmux nothing is written, and a failed write is ignored until the next event.
- A green summary plays the Telegram send effect its agent chose for how the turn went, one of 🎉 🔥 👍 ❤️ 👎 💩, or none at all.
- `/status` reports session state, `/fleet` lists omp tmux windows, and all commands sit in the bot menu.
- `/conduct <name>`, with the task's brief on the lines after it, opens an omp session in a new tmux window that conducts that task. Closing it leaves the task dormant, the same command resumes it, and a bare `/conduct` lists the tasks. Each live session that ends a turn is mentioned to every live conductor once, the conductor invites the ones that belong through a Join or Skip card, and a session that joined reads its tasks and their conductors every turn. A session opened through `upstream_launch` or a `notify_session` card joins every task its requester belongs to or conducts before its first turn. A member leaves when it is closed or can no longer be restored, and once the last one has left the conductor sends a closing notice and closes.
- A conductor raises what it finds between members, such as two sessions editing the same files, as one card each. A finding it tells the members about itself skips the card and shows on the board. Tell the sessions sends its suggested message as a message from the conductor, Resolved and Not a problem settle the card for good, and a reply to the card reaches the conductor. A member that has finished gets a completion card carrying its own close buttons and Not done.
- Members record claims on work and proposed decisions in the task's register before acting, and see what the others hold. The conductor accepts an entry or objects to it, and an objection reaches you as a card to uphold or overrule. An entry the conductor leaves unanswered for ten minutes stands accepted, and a member that leaves frees its open claims.
- A conductor's turn-end status reaches Telegram when you prompted the turn, when it asks something or is red, or when the list of what waits on you changed. Otherwise it is recorded and shown on the board.
- Members send their conductor updates on their own. A member silent for four awake hours, or the limit you ask the conductor for, is checked on through its transcript since its last update, unless it is waiting on you. The conductor also reviews every turn of the member on top of the focus vote, hears when two members of one repository change the same files, committed or not, hears when the branch a member's pull request is stacked on moves or merges, hears when a member waits on a session that closed before finishing, and hears when a member looks finished so it can confirm that with a completion card.
- Context compaction announces itself; retries and model fallbacks show as a provider note on the board and in `/status` rather than a message per session.

## Grading with reactions

React to any message a session sent and the reaction is kept as a grade on it. The scale is +3 🏆 💯 🤩 ❤️‍🔥 🎉 🔥, +2 👍 ❤️ 👏 😍 🥰 👌 🙏 😁 🤣, +1 😎 🤝 🫡 🆒 👀 🤓, 0 🤔 🤨 😐 🤷, -1 🥱 😴 🙈 😢 💔, -2 👎 😨 😱 😭 🤯, -3 💩 🤮 🤡 🤬 😡 🖕. Any other emoji is kept without a grade and returns a reaction error containing the scale.

A grade of -2 or lower on something the agent wrote triggers a redo: an open question gets a restate request carrying the context a phone reader needs; a turn-end status, standing question, snippet, file or `notify_voice` note starts a turn asking for that message redone with the right tool. Bot notices, voice notes reading a message aloud, ended sessions, and closed questions keep their grade without a redo.

Every change of reaction appends one line to `~/.omp/agent/notify-telegram/feedback.jsonl`: `version`, `updateId` (the Telegram update id), `at` (reaction time in ms), `messageId`, `emoji` (reactions now set, empty when you take one back), `previous`, `grade` (lowest graded emoji, `null` when any emoji is outside the scale), `redo`, and `message`, the record of what was sent: `kind` (`status`, `question`, `standing`, `snippet`, `file`, `approval`, `notice` or `voice`), the `text` as sent, the `session` (omp session id, routing tag, badge emoji, name, working directory) and, for statuses and questions, the `payload` the tool was called with. The last line per message is its current state; sent records live under `notify-telegram/sent/<message id>.json` for ninety days, so feedback remains self-contained after they expire.

## Messaging between sessions

Agents in different live sessions write to each other with `session_message`, addressing a peer by its badge emoji, or by its tag when it has none, and a bare call lists the live sessions. A message reaches a busy peer at its next step without interrupting its tool calls, wakes an idle one, carries an id that an answer quotes in `reply_to`, and appears only in the two transcripts. A chain stops after twenty hops unless the user prompts one of the sessions in between.

## Priority vote

Every turn end ranks the other live sessions twice through `notify_status`, once for your attention and once for CPU, and `priority_vote` updates either ranking mid-turn. The session holding the Telegram connection tallies the live ballots every thirty seconds with a modified Borda count in which no session ranks itself. The attention order sorts `/status`, `/fleet` and the pinned board, and sets the tmux window option `@omp_vote` to `top` on the winner's window. The CPU order sets `CPUWeight` on each tmux pane's scope through the systemd user manager, from 25 to 400 geometrically with the default 100 at half the attainable points, and gives the default back once the session ends. A window marked `@omp_priority high` in omp-tmux outranks every vote in both orders.

Heavy `bash` commands (cargo builds and tests, `npm test`, `make`, `docker build`) take a lease. One runs at once while the machine's pressure stays low, its filesystem has room and no higher-ranked session waits. The first four out are admitted on that alone. From the fifth to the cap of sixteen, each also waits until the newest lease is 15 seconds old, long enough for its load to show in the pressure reading. Otherwise nothing runs and the next grant, in resource-vote order, wakes the session. The `leases` object in the config file overrides `limit`, `paceFrom`, `paceMs`, `cpuPressure`, `memoryPressure`, `ioPressure`, `diskFloor` and `reserveMs`.

## Dependencies between sessions

Sessions record what they wait on with `session_graph`, and `upstream_launch` links a child to the session that launched it, so the graph keeps a year of dependency chains across restarts. Agents report their own status, and the session holding the Telegram connection polls each pull request on GitHub every ten minutes. An outcome such as a push, a merge or a fix found not needed wakes every session waiting on it, or, when that session has ended, is held and raises a Telegram card offering to resume it. A launching session waits for its upstream child's fix to end, so the child's push and opened pull request reach it without starting a turn. `/deps` sends the unfinished work of the last week as a Mermaid diagram rendered by [`mmdc`](https://github.com/mermaid-js/mermaid-cli), followed by the status of each session in it. `/deps <text>` searches the whole year instead, finished work included, and draws every chain holding a match. `/resume` lists the ended sessions with updates waiting.

The card names the tmux tab the session ran in. Resume reopens the session at that tab number in its tmux session, the same way Restore does, and delivers its held updates, and the card then names the tab it opened in and drops its buttons. Later keeps the offer open, and No closes it without buttons. Held updates remain available through `/resume` or a manual resume, and a new update raises a fresh card.

`pr_watch` tells a session about pull requests it cares about. `add` reports a pull request's current state and watches it from then on. Without asking, a session watches the pull requests a `gh pr create` in its bash opens, those opened within a week for a branch it pushed from bash (found through the link GitHub prints after the push), the one it names in `session_graph`, and the one found for an upstream launch's branch. The first two are watched from scratch, so reviews, comments and CI results that came before the watch arrive as news too. A merge, a close, each new review, bots included, each new comment in its conversation by anyone but the account `gh` acts as, marked when a maintainer wrote it, each newly failing check on the head commit, its checks turning fully green, and a new conflict with the base branch that keeps GitHub from merging each reach the session as an update written by no one, which joins a running turn or wakes an idle session. Once the session has ended, merges, closes, reviews and comments are held for its resume card, which wakes the session with them when you resume it, and CI changes and conflicts are left out. `remove` stops a watch and `list` shows them. The session holding the Telegram connection fetches every watched pull request once a minute, in GraphQL queries of at most fifty pull requests each. `pr_watch add` with `repo` and optional `author`, `label`, `head` and `title` filters waits for the next matching pull request opened on a repository, and `release_watch` waits for the next version of a crate on crates.io or of a GitHub repository's releases, optionally one declaring a given dependency. Either wakes the session once, held for the resume card when it has ended, and then ends.

## Restoring after a crash or reboot

A session that dies without shutting down, whether its omp process was killed or the whole machine went down, is kept aside with its folder, flags, tmux session, tab number and open questions. So is a session that a reboot or poweroff shut down, which systemd reports while it stops the machine, and its red pin stays up. The first omp to start afterwards, or the one holding the Telegram connection within fifteen seconds of a lone death, posts one card listing every session that ended together and the state each was in. A tap on Restore reopens it with `omp --resume` at its old tab number in its tmux session, creating that session detached when a reboot took it and appending the window when another one holds that number. The reopened session takes back its badge, reply routing and standing question. One cut off mid-turn is told what happened, and asks on Telegram whether to continue only when work remains. Dismiss clears the card's buttons and leaves the transcripts for a manual `omp --resume`. A session closed by hand is never offered, nor is a process still running on the same boot, as after a suspend, and the records expire after a week.

A session whose terminal stops drawing while omp keeps running gets a card too. Each session shows a `♥` clock in its status line, and the session holding the Telegram connection compares it with what the tmux pane shows. A pane stuck on an old clock for two minutes, or a typed key that changed neither the editor nor the pane for a minute, saves the session record, the pane and the tail of the process's omp log under `frozen/` in the state folder, then offers Restart, which respawns the pane with `omp --resume`, and Dismiss.

`/shutdown` and `/reboot` wind sessions down with a ten-minute deadline, or a duration such as `/shutdown 30m`, `/reboot 90s` or `/shutdown 1h`, then power off or reboot the machine once every other session is down. The progress card offers Stop now and Cancel until power-off begins. If cancelled or refused, the machine stays up and Restore or Restore all on the restore card reopens stopped sessions.

A power-off or reboot started outside Telegram also winds sessions down within logind's delay limit. Busy sessions are aborted at once, with five seconds reserved for the machine to finish shutting down.

After a wound-down shutdown, sessions reopen automatically at boot through the `omp-telegram-boot.service` user unit installed by `node setup.mjs`, or by `node setup.mjs --boot-unit` on an already configured machine. Lingering must be enabled with `loginctl enable-linger`.

### Power-off permissions

An administrator installs this [polkit rule](https://polkit.pages.freedesktop.org/polkit/polkit.8.html) once in `/etc/polkit-1/rules.d/49-omp-telegram-power.rules`, replacing `YOUR_USER` with the account running omp. It permits noninteractive [logind power-off and reboot](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.login1.html) without granting the `-ignore-inhibit` actions.

```js
polkit.addRule(function (action, subject) {
	if (
		subject.user === "YOUR_USER" &&
		[
			"org.freedesktop.login1.power-off",
			"org.freedesktop.login1.power-off-multiple-sessions",
			"org.freedesktop.login1.reboot",
			"org.freedesktop.login1.reboot-multiple-sessions",
		].indexOf(action.id) >= 0
	) {
		return polkit.Result.YES;
	}
});
```

## Upstream fixes

`upstream_launch` sends a card offering Launch, Cancel and **Upstreaming has already started**, and returns at once. The session holding the Telegram connection answers the tap, so the card outlives the tool call and the session that asked. Launch preserves existing clone remotes, cuts `upstream/<slug>` from the target's default branch, and opens an `omp` session in a `tmux` tab of the requesting session, using the writable target repository or a fork. The outcome, and any text reply to the card, reach the requesting session, held for its resume card when it has ended. A failed launch keeps its buttons for a retry, an unanswered card expires after seven days, `list` shows the requests and upstream sessions for a repository, and `retract` withdraws a session's own request, or a launch whose session has not started an hour later along with its unused worktree and branch, and deletes its card.

Both `upstream_launch` and `notify_session` take an optional `model`, any selector `omp --model` accepts, with a one-sentence `modelReason`. The card then offers Launch on that model beside Launch on the default, and a launch on the proposed model fails on the card at once when that model's server does not answer, so a stopped local server costs no worktree.
