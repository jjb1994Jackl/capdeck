# HTML to PNG

Use a recent Chromium executable and trusted local HTML with local assets. Pin Chromium and fonts when rendering reproducibly.

```sh
node tools/visual-renderer/index.mjs jobs.json output /usr/bin/chromium
```

A jobs file is an array of objects with `input` (relative to the JSON file), `name` (a PNG filename), `width`, and `height`. Rendering uses private temporary browser profiles. The Chromium sandbox stays enabled.
