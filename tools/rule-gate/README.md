# Text and image rule gate

```sh
node tools/rule-gate/index.mjs rules.json output
```

```json
{
  "texts": [{"file":"summary.md","required":["Review"],"forbidden":["Placeholder value"]}],
  "images": [{"file":"cover.png","width":1080,"height":1440}]
}
```

Set `sha256` on an image rule to compare a known digest. The command checks UTF-8 text, PNG headers, dimensions and hashes. A failure exits with code 1. Rules and creative content stay in the caller's project.
