#!/bin/sh
set -eu
# Enable tailnet HTTPS and restrict access through tailnet grants before running.
exec tailscale serve --bg http://127.0.0.1:{{PORT}}
