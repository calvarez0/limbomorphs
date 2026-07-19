#!/bin/sh
# Render the drawing-feature figure to PNG with headless Chrome.
# The page computes the distance fields on load; the canvas is 1648x712.
cd "$(dirname "$0")"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    --headless=new --disable-gpu --hide-scrollbars \
    --window-size=1648,712 \
    --screenshot=drawing_feature_figure_v4.png \
    "file://$PWD/figure-drawing-feature-charter-v4.html"
