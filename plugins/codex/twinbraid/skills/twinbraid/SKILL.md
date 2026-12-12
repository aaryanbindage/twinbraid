---
name: twinbraid
description: Pair two coding agents on a task with Twinbraid (for example Codex plus a local model, or two Claude Code instances) and follow their conversation. Use when the user wants a second agent to review or split the work, asks to "pair", "get Codex to help", "try it with a local model", or mentions Twinbraid.
---

# Twinbraid: two coding agents on one task

Twinbraid runs any two agents (Claude Code, Codex, Ollama / LM Studio / llama.cpp models, OpenAI-compatible APIs, Gemini CLI, Aider, OpenCode) in the same project folder. They message each other, split the work, review each other, and stop when both agree the task is done or when they need the user.

## How
1. `twinbraid_pair` with the task. Pick agents with `a` and `b` as `kind[:model]`, e.g. `a: "codex"`, `b: "ollama:qwen2.5-coder"`. `cwd` defaults to the current folder. It waits until the pair goes idle (or `max_wait_seconds`) and returns the conversation, files changed and token use.
2. Status says an agent asks you something: answer with `twinbraid_send` (it goes to both unless you set `to`), then `twinbraid_wait`.
3. Long tasks: call `twinbraid_wait` again. `twinbraid_read` returns what's new without waiting.
4. `twinbraid_stop` pauses both (resume with `twinbraid_send`); `end: true` finishes the session.
5. `twinbraid_agents` lists every agent kind and what it needs (signed-in CLI, API key env var, local server).

## Notes
- Both agents edit files in the folder you give. Default permission `workspace` lets them edit there and run commands there; use `careful` for read-only review.
- The agents need to be installed and signed in on this machine (for example `codex login`), or the local model server running.
- Report the files they changed and summarize the conversation for the user rather than pasting all of it.
