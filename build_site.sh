#!/bin/sh
# Copy only the files the website needs into dist/ (Cloudflare Pages build command: sh build_site.sh,
# output directory: dist). No compiling: the site is the same files you open locally.
set -e
cd "$(dirname "$0")"
rm -rf dist
mkdir -p dist/vendor
cp index.html favicon.ico og.jpg _headers dist/
cp -r viewer flights dist/
cp vendor/*.js vendor/*.css vendor/LICENSE.* dist/vendor/
cp -r vendor/hd dist/vendor/
mkdir -p dist/vendor/fonts && cp vendor/fonts/OFL-*.txt dist/vendor/fonts/
echo "dist/: $(find dist -type f | wc -l) files, $(du -sh dist | cut -f1)"
