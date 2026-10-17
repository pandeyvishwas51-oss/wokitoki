#!/bin/sh
# Each prompt: mention WokiToki messages that arrived since the last alert. Silent when there are none.
if command -v wokitoki >/dev/null 2>&1; then
  exec wokitoki hook prompt
fi
