# catchup

A Claude Code mod: `/catchup` toggles a side pane with a one-line-per-entry timeline of the session: each message you sent, and under it each piece of text Claude wrote back during that turn, so replies that scrolled away under tool output stay in view. Press any line to scroll the transcript back to it.

```
11:32 • fix the login redirect ········· 4m12s
      ├─ Looking at the auth middleware first.
      ├─ Found it: the callback URL drops the query.
      └─ Fixed and tested; redirect keeps ?next=.
      │
11:40 ● also check logout ··············· working…
      ├─ Checking the logout handler now.
```

- The right edge shows how long Claude took: `working…` while it runs, `✗` if interrupted, `!` on an error or refusal. Pauses of 10+ minutes show on the rail.
- Jumping needs Claude Code's fullscreen layout; in the normal layout the terminal owns the scrollback.
- Only your own messages head a thread: what you typed (or sent from Remote Control, an SDK host or as yourself through a plugin) and your `!` commands, shown as `! <command>`. Anything else that starts a turn (an agent's message, a background task's notification, another session's, a schedule's, a command's output) gets no row: what Claude says then goes on under your last message, and its time adds to that turn's.
- `--resume` rebuilds the list from the conversation (times unknown there: `--:--`). The saved rows don't say who sent them, so there a row counts as yours unless it opens with a tag other than `<bash-input>` or `<command-name>`; a message you typed that starts with `<` is the one it gets wrong. `/clear` empties the list. Subagents' text is left out.

## What it hooks (it reads; it never changes or blocks anything)

- `session.start`: registers `/catchup`; after a resume, reads the conversation to rebuild the list.
- `session.end`: empties the list on `/clear`.
- `command.run` (`catchup` only): opens or closes the pane.
- `prompt.submit`: notes who sent a message to the idle session, as the engine stamps it (`e.origin.kind`: `composer`, `bridge`, `sdk`, `slack-ping`, or a plugin's `asUser` is you; everything else is not).
- `turn.start` / `turn.complete`: opens a turn under your message when the engine said it was yours, or under your `!` command's `<bash-input>` row (a `!` command raises no `prompt.submit` and its rows are stamped `unclassified`, so that tag is all there is to go by); any other turn is folded into the one before it. Each is timed.
- `tool.call` and `turn.complete`: read the conversation rows written since the last read and add Claude's text on the main conversation not yet listed, so text Claude wrote before a tool call shows as the call starts. It hooks no `session.append`: an organization's security plugin (`cc-plugin-sec-default`) passes that event on past a person's mods, so such a hook would be skipped.
- `ui.render` of its own pane: draws the list.

## Develop

`claude plugin validate .` · `claude plugin test .` · run with `claude --plugin-dir .`
