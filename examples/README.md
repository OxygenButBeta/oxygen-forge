# Examples

Run with [`tsx`](https://github.com/privatenumber/tsx) (no build step needed):

```bash
# (a) Stream a chat from a NIM model  — needs an API key
NVIDIA_API_KEY=nvapi-... npx tsx examples/01-stream-chat.ts

# (b) Agent loop creating + editing a file in a sandbox — runs offline with a stub if no key
npx tsx examples/02-agent-edit-file.ts

# (c) Structured git diff, pretty-printed — creates a throwaway repo if none given
npx tsx examples/03-git-diff.ts [path-to-repo]
```

Examples (b) and (c) run **without** an API key or existing repo. Example (a) needs `NVIDIA_API_KEY`.
