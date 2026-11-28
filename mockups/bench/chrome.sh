#!/bin/zsh
# Headless Chrome driver for the app and the mockup pages. Run from the repo root with vite running.
#   zsh mockups/bench/chrome.sh dump  '<path?query>' <virtual-time-ms>            prints the #result text
#   zsh mockups/bench/chrome.sh debug '<path?query>' <virtual-time-ms>            title, #result, console errors
#   zsh mockups/bench/chrome.sh shot  '<path?query>' <virtual-time-ms> <out.png> [W,H]
#   zsh mockups/bench/chrome.sh real  '<path?query>' <timeout-ms>                 real-time run, page POSTs its report
# Environment: PORT (vite port, default 5179), COLLECT_PORT (default 5180),
#   CHROME_GPU=swiftshader|metal (default swiftshader; use metal for frame-time measurements),
#   CHROME (browser binary; default Google Chrome, e.g. the Playwright headless shell as a fallback).
# Frame rates are only meaningful in `real` mode: --virtual-time-budget freezes the clocks.
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
mode=$1; url="http://localhost:${PORT:-5179}/$2"; budget=${3:-10000}
cport=${COLLECT_PORT:-5180}
gpu=(--use-angle=swiftshader --enable-unsafe-swiftshader)
[[ $CHROME_GPU == metal ]] && gpu=(--use-angle=metal)
base=(--headless=new $gpu --enable-webgl --ignore-gpu-blocklist --no-first-run --no-default-browser-check
  --hide-scrollbars --mute-audio --force-prefers-reduced-motion)
common=($base --virtual-time-budget=$budget)
if [[ $mode == real ]]; then
  sep='?'; [[ $url == *\?* ]] && sep='&'
  node mockups/bench/collect.mjs $cport $budget &
  collector=$!
  sleep 0.3
  "$CHROME" $base --window-size=${4:-1440,987} "${url}${sep}collect=http://localhost:$cport" >/dev/null 2>&1 &
  browser=$!
  wait $collector
  kill $browser 2>/dev/null
  wait $browser 2>/dev/null
elif [[ $mode == debug ]]; then
  "$CHROME" $common --window-size=1440,987 --enable-logging=stderr --v=0 --dump-dom "$url" 2>&1 \
    | /usr/bin/grep -vE 'cv_display_link_mac|shared_image_manager|\[vite\] connect' \
    | /usr/bin/grep -iE '<title>|id="result"|CONSOLE|Uncaught|error' | cut -c1-300 | head -40
elif [[ $mode == dump ]]; then
  "$CHROME" $common --window-size=1440,987 --dump-dom "$url" 2>/dev/null \
    | /usr/bin/grep -o '<div id="result"[^>]*>[^<]*' | sed 's/.*>//'
else
  # the headless viewport is about 87 px shorter than --window-size
  "$CHROME" $common --window-size=${5:-1440,987} --screenshot="$4" "$url" 2>/dev/null
  echo "saved $4"
fi
