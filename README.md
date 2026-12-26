# Watch Party

A Chrome extension for watching videos in sync with friends.

## Install (everyone does this once)
There's a 52-second [video of these steps](tutorial/install-watch-party.mp4).

1. On the GitHub page, click **Code > Download ZIP**, unzip it and keep the folder somewhere permanent. If someone sent you a zip instead, unzip that.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top right) and leave it on.
4. Click **Load unpacked**, open the unzipped folder (`watch-party-main` from GitHub, `watch-party` from a zip) and choose the `extension` folder inside it. On Windows there may be two folders with the same name, one inside the other.
5. Click the puzzle icon in the toolbar and pin **Watch Party**.

Chrome will say it can read data on all websites. It needs that because video players often sit in frames from other addresses. It only runs in the tab you start or join a party in.

## Watch together
1. One person opens the video, clicks the Watch Party icon, then **Start a party**, and sends the code to the others.
2. The others click the icon, enter the code and choose **Join party**.
3. A link to the video appears at the top of the panel. Click it to open the same video. If it hasn't loaded, press play once.

Play, pause and skip work from the video itself, for everyone. The party ends when the host leaves or closes Chrome.

## If something goes wrong
- **"Click anywhere on the video page":** Chrome blocks sound until you click the page once.
- **"No video found yet":** press play on the video once. Some unusual players can't be controlled.
- **"This network blocks direct connections":** try another network, such as a phone hotspot.
- **Out of step after ads:** ads inside the video player differ per person and can throw off the sync. Pause until everyone's ads are done.
- **Chat isn't visible in full screen:** Chrome hides side panels there. The party keeps running.

## Privacy
Everyone in the party can see the address of the host's video page. It's only shared while that tab has a video on it. Some sites put personal details in their addresses, so check yours if you're unsure.

Chat and playback go straight between your browsers. The host and each friend can see each other's IP address. The free public PeerJS service introduces the browsers to each other; it sees the room code and connection details, but not chat, the video link or what you're watching.

## For developers
`./tests/run_unit.sh` tests the party rules. `python3 tests/party_test.py` runs real parties in separate Chrome copies. See `DESIGN.md`.
