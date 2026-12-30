# Remote mode

Remote mode lets a phone follow and steer the chats of the computer that runs Ataraxia: read what the
agents do, answer their questions, allow or deny what they ask to run, stop them, and start new chats.
There is no account. The computer is the only thing that decides who is let in.

```
phone (PWA)  <--- direct, end to end encrypted --->  computer (Ataraxia)
       \                                                  /
        '------ remote.useataraxia.com (introduces) ------'
```

`remote.useataraxia.com` is one Cloudflare Worker (`apps/remote`). It serves the phone's app, puts a
phone and a computer in touch (a Durable Object per room), and hands out STUN servers. It never sees
what they say, and it does not decide who is allowed: the computer checks everything.

## Pairing

1. Settings > Remote > Pair a phone shows a QR code and a link, `https://remote.useataraxia.com/#v=1&s=…&h=…`.
   `s` is a 256-bit secret and `h` the fingerprint of the computer's public keys. They are in the
   fragment, which no server receives, and the phone's page removes them from the address at once.
2. The phone makes a key pair (below), and sends its public keys with a MAC under a key derived from
   `s`. Only someone who read the link can write that. The computer answers the same way, with its own
   public keys; the phone checks they hash to `h`.
3. Both sides derive six digits from the key agreement. The person confirms they match on the
   computer, and chooses what the phone may do (read, read and send messages, everything).
4. The link works once and for five minutes (time to add the app to an iPhone's home screen). Three wrong messages burn it.

## What a phone holds

A phone has two keys, and every proof needs both:

- A **passkey** (WebAuthn, ES256) in the phone's secure hardware, which signs only after the person's
  face or fingerprint.
- An **ML-DSA-65** key (FIPS 204), whose 32-byte seed rests in the browser's storage encrypted with a
  secret that only the passkey can produce (the WebAuthn PRF extension). The seed is in memory only
  while the app is unlocked, and is erased after ten idle minutes or a minute in the background.

The reason for two: no browser can hold a post-quantum key in hardware yet, and no platform
authenticator signs with a post-quantum scheme. Together they hold while either family is unbroken.
A phone whose authenticator has no PRF seals the seed with a non-extractable browser key instead; the
computer is told, and Settings shows it.

The computer has an ECDSA P-256 identity and an ML-DSA-65 key managed exclusively in Rust and
stored on the computer: a `0600` file in a `0700` folder, left out of Time Machine, on macOS and
Linux, and under Windows DPAPI on Windows. macOS used the Keychain until its item turned out to name each
build of the app (Ataraxia has no Developer ID, so every update asked for the login password again); keys
found there are moved to the file once, and a Keychain read that is refused never makes new keys. The file
is read only if it is a regular file (never a link), and one that others could read is closed to them first.
Private keys never enter the webview; phones pin both public keys.

## A session

Every time a phone connects it runs a handshake over the introduction server:

- **Key agreement**: X25519 and ML-KEM-768 (FIPS 203), combined through HKDF over the whole
  transcript. A recording made today stays closed to a quantum computer of the future.
- **The computer signs** the transcript with ECDSA and ML-DSA-65; the phone checks both against the
  keys it pinned.
- **The phone proves its person** with a WebAuthn assertion over its own hello, which only it knows
  the ephemeral secrets of, and signs the whole transcript (assertion included) with ML-DSA-65.
  The computer asks for the assertion unless it saw the person on that phone in the last ten minutes;
  a phone without one answers `confirm` and waits for a tap, because a browser only allows a
  passkey prompt right after something the person did.

Then the phone and the computer try a WebRTC data channel (STUN only), and fall back to the
introduction server relaying the same sealed frames when none opens in eight seconds. Frames are
AES-256-GCM with a counter nonce, so a replayed or reordered frame is refused.

## What each request needs

| Level | Requests | Proof |
| --- | --- | --- |
| 0 | list chats, read a chat, read an attachment | the session |
| 1 | send a message, queue one, stop an agent, change the model | an ML-DSA-65 signature over this request, this session and a number that only grows |
| 2 | allow what an agent asks to run, start a chat | the same, and a WebAuthn assertion made for exactly this request: the phone asks for the person's face or fingerprint again |

Each phone also has a ceiling the person set on the computer, which can be lowered at any time and
takes effect on the next request. An unknown request is level 2.

## What it does not protect

- **The app's code comes from the server.** Whoever controls the deploy of `remote.useataraxia.com`
  can serve a phone code that reads the chats or signs for the person while the key is unlocked. A
  service worker cannot fix that, because the worker also comes from the server. Keep the deploy
  token and the main branch protected, and deploy a release you have read; a native phone app would
  remove this.
- The post-quantum code is `@noble/post-quantum` and `@noble/curves`, which at the time of writing
  state that they have not been independently audited. They are tested here against round trips and
  tampering, not against the NIST vectors.
- A synced passkey (iCloud Keychain, Google Password Manager) is not "this phone only". The ML-DSA
  seed is, because the encrypted copy lives only in that phone's storage.
- The computer's host keys are managed in Rust (a private `0600` file on macOS and Linux, Windows DPAPI), and the signaling/WebRTC transport runs in a non-throttled hidden webview with macOS App
  Nap inhibited so phones can connect even when no chat is running.
- There is no TURN server: behind a network that blocks every direct path the sealed frames go
  through the Worker, which can only see their size and timing.
- An iPhone keeps a home-screen app's storage apart from Safari's. Pair from the app on the home
  screen; a browser tab's storage may be erased after a week without use.

## The phone's interface

When the computer is not mirroring its own window, the phone shows its own app, built to feel like
one installed on the phone (`apps/remote/src`). It is a PWA: it opens offline from a cached shell
(the sessions themselves still come from the computer, and nothing about them is cached), and its
bars take the canvas colour: `theme_color` and `background_color` in the manifest, and a
`theme-color` meta that follows the theme.

**Screens.** Tabs at the foot (Sessions, New chat, Settings; a sidebar on a wide screen). Sessions
and Settings have a large title that hands over to the bar as it scrolls, and grouped rows. A chat
is pushed over the tabs and slides in from the right; going back slides it out. The slide only runs
when the person asked for it (a tap, the Back button of the app), never for the system's own back
gesture, and never with `prefers-reduced-motion`.

**Modes.** A chat has the desktop's mode picker above the message box (`chat.work` says what the
mode is, `chat.setMode` changes it). Plan & Execute draws the desktop's own stage bar, plan,
progress and Virtual PRs: a plan is commented by selecting its text, "Execute plan" is
`chat.approvePlan` followed by the message that starts the work, and a diff is read with
`chat.planDiff`, which the computer only answers for a file a step of that chat recorded. A
Multitask run shows its bar, its workers (each opens its chat) and what they said, and ends the way
it does on the computer, listing what it clears away first. Reading is level 0; changing the mode or
executing a plan is level 1. A computer too old to know `chat.work` shows none of this.

**Menus.** The app's own menu replaces the browser's: right click (or the menu key) opens a menu
at the pointer, kept inside the window; a finger gets an action sheet from the bottom with
Cancel. Each kind of item has its own menu: a session (open, pin, copy link, select, hide on this
phone, stop agent in red), a message (copy), the chat header (share, copy link, stop). Anywhere else
the general menu opens (sessions, new chat, settings, sync now, lock). Text fields and selected text
keep the system menu. The menu is a modal `<dialog role="menu">`: the page behind is inert, focus
stays inside, Escape closes it (and is not heard by anything behind), arrows, Home and End move,
and focus goes back to where it came from.

**Long press and selection.** A touch held for 450 ms (with a short vibration where the browser
allows it) on a session starts selecting; sliding more than 10 px cancels it, and the click that
ends the press does not open the chat. iOS never sends `contextmenu`, so this is our own detector;
Android's duplicate event is ignored. On text and in fields a long press is left to the system
(it selects text). While selecting: tap marks, unmarking the last one leaves; a bar on top
(Cancel, count, All/None) and one below (Pin, Hide, Stop); Escape cancels and Ctrl/⌘+A marks all.
The Back button leaves the selection, not the screen: one history entry exists while it lasts.

**Undo instead of asking.** Pin, hide and unpin happen at once and show a notice with Undo for six
seconds. They are kept on the phone only (ids in `localStorage`), never sent to the computer.
Stopping an agent is immediate too (the person can write to it again). Only what cannot be
undone asks first: forgetting the computer, in a confirmation sheet.

**Gestures and system.** Pull down at the top of Sessions to sync (not when it is scrolled, a
dialog is open or a selection is active). "Share conversation" opens the system share sheet with a
Markdown file on a phone, and downloads it on a computer.

**Colour.** All colours are tokens in `styles.css`, for light and dark. The accent colour is chosen
in Settings (six, each with a light and a dark variant), applied by setting `--cg-accent` and
`--cg-accent-bg`. `test/appearance.test.ts` computes WCAG contrast for the text tokens and every
accent in both themes (AA, 4.5:1).

**Checks.** `test/native.test.tsx` and `test/navigation.test.tsx` cover the gestures, menus,
selection, Undo and the slide; `test/appearance.test.ts` the contrast. They were checked by breaking each
defence on purpose and seeing a test fail. Real Chrome (emulated touch, 390 px and 1280 px, light and
dark, offline) was driven over the DevTools protocol; real iPhones and Android phones were not.

## Running it

```sh
pnpm --filter @ataraxia/remote-core test   # the protocol, with a software passkey
pnpm --filter @ataraxia/remote test        # the phone's app
pnpm test:remote-e2e                       # pairing, signed requests and revocation over `wrangler dev`, and the desktop's hidden window
E2E_SERVER=https://remote.useataraxia.com pnpm test:remote-e2e   # the same against the deployed Worker
pnpm --filter @ataraxia/remote deploy      # build and `wrangler deploy`
```
