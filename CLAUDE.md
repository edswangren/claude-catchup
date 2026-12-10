# catchup

## After every push or merge to main

Update the locally installed copy so new sessions run what's on main:

1. Make sure `version` in `.claude-plugin/plugin.json` was bumped in the change. Claude Code keeps one copy per version, so an update without a bump changes nothing.
2. Run `claude plugin update catchup@claude-catchup`. It installs from this folder, which the `claude-catchup` marketplace points at, so pull main first if it was merged elsewhere.
3. Check that `~/.claude/plugins/installed_plugins.json` lists the new version and the commit just pushed for `catchup@claude-catchup`.
4. Tell the user that the update takes effect in new sessions, or after a restart.
