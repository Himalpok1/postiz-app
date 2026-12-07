# Castrapid tracker

One page that answers: where are we, what do I do next, what is working, what needs a look, what was done, and everything else about the project. It runs at <http://localhost:4747>, only on this Mac, and starts by itself at login.

## How it stays up to date

Nothing here needs refreshing. The page gets new facts pushed to it.

| Fact | Where it comes from | How fast |
| --- | --- | --- |
| Finished work, unsaved work, things not on GitHub | Git in this folder | Within a second |
| Channels and their keys, plans and prices | The code itself | Within a second |
| App and website online, certificate | Asking the live sites | Every minute |
| What the server runs, parts running, disk, memory | One read-only SSH command | Every minute |
| Which keys and settings are on | Setting names on the server, never their values | Every minute |
| Failed posts, published posts, connected channels, accounts | Counts from the live database, read-only | Every minute |

The server is only asked while the page is open. "Check now" asks straight away.

## The one hand-kept file

`data/project.json` holds what nothing can detect: stages, tasks, decisions, milestones. Edit it and the page updates at once. A typo shows as a warning, and the last good version stays on screen.

A task with a `check` ticks itself:

- `{ "channel": ["x"] }`: a post has been published on that channel
- `{ "env": ["NAME"] }`: that setting exists on the server
- `{ "envAbsent": ["NAME"] }`: that setting is gone from the server
- `{ "flagOff": "DISABLE_REGISTRATION" }`: signup is open

A task without one is ticked on the page. The current stage is simply the first one with something unfinished.

## Starting and stopping

It runs from `~/Library/LaunchAgents/com.castrapid.tracker.plist`.

- Restart after changing `server.mjs`: `launchctl kickstart -k gui/$(id -u)/com.castrapid.tracker`
- Stop it for good: `launchctl bootout gui/$(id -u)/com.castrapid.tracker` and delete that file

The old tracker is kept in `archive/old-tracker-2026-11-05`. This folder isn't in git, so it exists only on this Mac.
