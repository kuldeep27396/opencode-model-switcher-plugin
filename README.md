# opencode-model-switcher-plugin

An [OpenCode Desktop](https://opencode.ai/docs/build/plugins/gui) plugin: switch models across every provider and see your recorded usage while you do.

![Composer toolbar with the Model switcher button](docs/after-toolbar-light.png)

| Models | Usage |
| --- | --- |
| ![Models tab](docs/after-models-light.png) | ![Usage tab](docs/after-usage-light.png) |

## Install

Add it to `plugins` in `opencode.jsonc` (global: `~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-model-switcher-plugin"]
}
```

Until it is published to npm, point at a local checkout instead:

```jsonc
{
  "plugins": ["/absolute/path/to/opencode-model-switcher-plugin"]
}
```

OpenCode Desktop asks you to enable the plugin the first time (Settings → Extensions → Plugins), and again whenever its files change.

## Use

- The chart button in the composer toolbar, `mod+shift+m`, or `/switch-model [query]` opens the **Models** tab: every model with a provider sidebar, search across providers, and sorting by Recent, Name, Most used or Cost. Picking a model switches the composer.
- `/model-usage` opens the **Usage** tab: recorded cost or tokens per provider, model or agent over 7, 30 or 90 days, this session's context, and any plan limits.

Numbers come from the server's `GET /api/experimental/session/stats` and `GET /api/experimental/usage/limits`. The stats endpoint has no agent dimension, so agent totals are read on demand from assistant messages (numbers only, never text). Costs are what OpenCode recorded; subscription allowances that the server doesn't expose are not shown.

![Usage tab, dark](docs/after-usage-dark.png)

## Develop

```sh
npm install
npm run typecheck   # strict, against @opencode/plugin's declarations
npm test
```

To try a change without installing it, run OpenCode Desktop with `--plugin-dir gui` (add `--plugin-hot` on a dev build to reload on save).

Needs OpenCode Desktop with plugin contract 1.22 or later (v2.7.0+). English only for now; other locales are a `gui/locales/<lang>.json` file away.

## License

MIT
