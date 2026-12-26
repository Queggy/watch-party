# Watch Party: design

**Why:** watch a movie in sync with friends on sites that have no party feature of their own.

**Goals:** one click to start, a code to join, shared play/pause/skip, waiting for whoever is buffering, chat.
**Non-goals:** sending the video itself, getting around logins, paywalls or copy protection, phones and TVs, code written for one particular site.

## Approaches considered
1. **Direct browser connections, free public matchmaking service (chosen).** Nothing to run or pay for. The party ends if the host leaves, and some strict networks block it.
2. **Small server.** More reliable, but somebody has to host and maintain it.
3. **Screen sharing.** No install, but poorer picture, and copy protection often shows a black screen.

## How it works
- The host's browser holds the one true state (playing or paused, and position). Friends connect only to the host.
- Any play, pause or skip goes to the host, which updates the state and tells everyone.
- Each browser corrects itself: small gaps by playing up to 8% faster or slower, gaps over 2 seconds by jumping.
- If someone's video stalls, the party holds. After 30 seconds it carries on without them.
- Playback speed is always 1x in a party.

## Parts (`extension/`)
| File | Job |
|---|---|
| `core.js` | Party rules, no browser features, so it can be tested alone |
| `net.js` | Matchmaking and direct connections |
| `party.js` | Runs the party in a hidden page, so closing the panel doesn't end it |
| `player.js` | Finds and controls the video on the page |
| `background.js` | Adds `player.js` to the one tab in the party |
| `panel.*` | Side panel: start, join, chat |

## Privacy
`player.js` only runs in the tab you pick. The address and title of the host's video page are shared with the party, only while that tab has a video. Friends' addresses are never sent. The connections are direct, so the host can see each friend's IP address and they can see the host's. The matchmaking service sees the room code and connection details, not chat.
