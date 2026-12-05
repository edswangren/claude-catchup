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
- `--resume` rebuilds the list from the conversation (times unknown there: `--:--`); `/clear` empties it. Subagents' text is left out.

## What it hooks (it reads; it never changes or blocks anything)

- `session.start`: registers `/catchup`; after a resume, reads the conversation to rebuild the list.
- `session.end`: empties the list on `/clear`.
- `command.run` (`catchup` only): opens or closes the pane.
- `turn.start` / `turn.complete`: opens each turn with the message that started it, and times it.
- `session.append`: notes each text block Claude writes on the main conversation, with its transcript row id, as it's stored.
- `tool.call` and `turn.complete`: read the conversation rows written since the last read and add any of Claude's text not yet listed, so nothing is missed where another plugin (an organization's policy plugin, say) passes `session.append` on past this one.
- `ui.render` of its own pane: draws the list.

## Develop

`claude plugin validate .` · `claude plugin test .` · run with `claude --plugin-dir .`
