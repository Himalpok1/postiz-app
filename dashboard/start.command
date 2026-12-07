#!/bin/zsh
# Double-click in Finder to start the tracker and open it in your browser.
# Close this Terminal window, or press Ctrl+C, to stop it.
cd "$(dirname "$0")" || exit 1
exec node server.mjs --open
