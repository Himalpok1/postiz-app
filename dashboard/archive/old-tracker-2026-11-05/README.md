# PostvixFork tracker

A local dashboard for following the development of this project. It needs Node and nothing else.

## Run it

Double-click `start.command` in Finder, or run:

```sh
node dashboard/server.mjs --open
```

It opens at <http://localhost:4747> and only listens on this computer.

## What it answers

| Section | Where the answer comes from |
| --- | --- |
| How is it going? | Status you set, added vs completed trend, written updates |
| What's the process? | Editable stages with completion checks |
| Where are we? | Current stage, focus, work in progress, and live facts from this folder |
| What have we achieved? | Finished work, reached milestones, completed stages, recorded achievements |
| What are we planning? | Milestones with dates and progress, plus a parked-for-later list |
| What do we have to work on? | Board: To do, In progress, Blocked, Done |

## Data

Everything is stored in `dashboard/data/tracker.json`. It is plain JSON and is safe to commit.
The page picks up edits to the file within a few seconds, so people and tools can both update it.

Main fields:

- `project`: `summary`, `startedAt`, `focus`, `health.status` (`unset`, `on_track`, `at_risk`, `off_track`), `health.note`
- `stages[]`: `name`, `goal`, `criteria[]` (`text`, `done`), `completedAt`. `currentStageId` points at one of them.
- `milestones[]`: `title`, `detail`, `targetDate` (`YYYY-MM-DD`), `completedAt`
- `items[]`: `title`, `notes`, `type` (`task`, `bug`, `decision`, `risk`), `priority` (`high`, `normal`, `low`), `status` (`todo`, `doing`, `blocked`, `done`, `later`), `milestoneId`, `createdAt`, `startedAt`, `doneAt`
- `log[]`: `kind` (`update` or `win`), `text`, `at`

Folder facts (file count, commits, branch) are read live from this project. The `dashboard/` folder is excluded, as are dependency and build folders.

Shortcut: press `N` anywhere on the page to add a work item.
