# Example orchestration blueprints

Use `global/multi-agent-dev.json`, `global/deep-research.json`, or `cn/content-studio-demo.json` as role and deliverable definitions. Each demo defines a mission event, role assignments, dependencies, outputs, and review points.

ACC lists blueprint IDs as available presets and submits a `mission.new` event with the selected ID to a local agent-autoloop hub. In your own hub, bind the matching preset to configured rules, assign available workers to the roles, and connect stages to completion and approval events. Configure ACC's `artifactRoots` to match the resulting output directories. The reviewed demo JSONs contain no worker credentials or site-specific rules.
