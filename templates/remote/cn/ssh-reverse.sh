#!/bin/sh
set -eu
exec ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
  -R 127.0.0.1:{{REVERSE_PORT}}:127.0.0.1:{{PORT}} '{{SSH_USER}}@{{JUMP_HOST}}'
