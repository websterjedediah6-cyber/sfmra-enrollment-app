#!/bin/zsh

URL="http://localhost:3000"

if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --incognito "$URL"
else
  open "$URL"
fi
