# Agent Watch

A Claude Code mod that shows your subagents in a pane beside the chat. The pane shows each agent's status, live content, tokens, context use and estimated API cost. It covers Anthropic, OpenRouter and opencode, and it has budget alerts and six colour schemes.

## What it shows

- **Agents:** one card for each subagent, with its provider, status, a token graph, a context bar and the estimated cost.
- **Content:** the last messages and tool calls of the agent you select. Press "Open full transcript" to see all of it.
- **Costs:** input, output and cache tokens and the price per million tokens for each agent. It also shows cost by provider and today's spend against your budget.
- **Providers:** where each number comes from, OpenRouter credit (if you add your key) and today's opencode usage.

All costs are estimates (marked `~`). Do not use them for billing.

## Size and position

- **Desktop app:** the pane docks beside the chat. Drag its edge to make it wider or narrower. Press **Full** to fill the window (Esc goes back), or **Widget** to make it a small corner card.
- **Terminal:** run `/agent-watch`. Use `/agent-watch wide` or `/agent-watch narrow` to change the width.

## Commands

| Command | What it does |
|---|---|
| `/agent-watch` | Open the pane |
| `/agent-watch full` | Fill the window |
| `/agent-watch widget` | Small corner widget |
| `/agent-watch wide` / `narrow` | Ask for 12 columns more or less |
| `/agent-watch scheme <name>` | `neon`, `amber`, `matrix`, `frost`, `paper`, `contrast` |
| `/agent-watch close` | Close the pane |

The **Scheme** button in the pane also goes to the next scheme. Your choice is kept for later sessions.

## Alerts

- When today's estimated spend reaches the alert percent (default 80%) of your daily budget (default $10), you get a toast and a system notification. You get another at 100%. Each fires once a day.
- When a running subagent uses 80% of its context window, you get a toast.

Set the budget, the alert percent, the default scheme and an optional OpenRouter key in `/config`.

## Where the numbers come from

| Provider | Source |
|---|---|
| Anthropic | Claude Code's own `/cost` record |
| OpenRouter | OpenRouter's public price list (`openrouter.ai/api/v1/models`), used when Claude Code runs through OpenRouter (`ANTHROPIC_BASE_URL`) or when a model id has the `vendor/model` form. Credit left needs your key. |
| opencode | opencode's local data on this computer: `storage/message` JSON files, else `opencode.db` read with `sqlite3`, else `opencode stats --days 1`. Messages with a cost of 0 are priced from OpenRouter's list. |

## Install

At the prompt of a terminal session:

```
/plugin install agent-watch --marketplace samrat74/agent-watch
```

Answer `y` to add the marketplace, then press Enter for the user scope. A screen then asks for the budget, alert percent, scheme and optional OpenRouter key.

From a shell:

```
claude plugin install agent-watch --marketplace samrat74/agent-watch
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `samrat74/agent-watch`, then Add plugin.
