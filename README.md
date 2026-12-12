# Claude Buddies

Claude Buddies: a minimal Claude chat on a starfield, with **Buddy** — a glowing ASCII character who lives behind the input line. He peeks out, pops up, walks to your cursor, waves, dances, stargazes, trips, naps, and reacts to replies.

## Run locally

```bash
ANTHROPIC_API_KEY=sk-ant-... npm start
# open http://localhost:3000
```

No dependencies — just Node 20+.

## Environment

| Var | Default | What it does |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | — | Required. Kept on the server, never sent to the browser. |
| `MODEL` | `claude-opus-5-5` | Model used for replies. |
| `MAX_TOKENS` | `1024` | Max reply length. |
| `RATE_LIMIT` | `20` | Messages per IP per window. |
| `RATE_WINDOW_MIN` | `10` | Rate-limit window in minutes. |
| `SYSTEM_PROMPT` | built-in | Override the assistant's system prompt. |

## Deploy on Render

Uses `render.yaml`: a Node web service, `npm start`, health check `/healthz`. Set `ANTHROPIC_API_KEY` in the service's environment.
