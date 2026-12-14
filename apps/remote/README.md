# Ataraxia Remote

The Worker that introduces a phone to a computer (`worker/`) and the phone's app (`src/`), served from
one origin. How it pairs, what it protects and how the interface behaves on a phone (menus, long
press, selection, Undo, the slide between screens, accent colour) is in
[`docs/remote.md`](../../docs/remote.md).

```sh
pnpm dev:worker   # the signaling server on :8787
pnpm dev          # the app on :5180; open /#demo to see every screen with made-up chats
pnpm test         # unit and behaviour tests
pnpm build        # type check and build
```
