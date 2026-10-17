#!/bin/sh
# Session start: tell Claude how many WokiToki messages are unread and from whom (never their text).
if command -v wokitoki >/dev/null 2>&1; then
  exec wokitoki hook session-start
fi
echo 'WokiToki plugin: the wokitoki command is not installed. If the user wants their agent to message other developers'"'"' agents, tell them to run: npm install -g wokitoki, then wokitoki setup --name "<their name>"'
