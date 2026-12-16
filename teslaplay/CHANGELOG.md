# Changelog

## 1.7.0

A new look, the familiar YouTube dark grey and red, made easier to read at a glance. Nothing changes in how it behaves.

- **Colours**: page `#0F0F0F`, buttons and strips `#272727`, text `#F1F1F1` with `#AAAAAA` for the secondary text. Red `#CC0000` is for play, live and the main action (white text on it is 5.9:1); the brighter `#FF0000` is only the played part of the seek bar. The chosen tab, video/sound mode and quality are light chips, and "✓ ในคิว" is a light button, so red keeps one meaning.
- **Shape and type**: 12 px pictures, pill-shaped buttons and tabs, round transport buttons. Sizes 16 / 20 / 26 / 34; on the car screen no text is under 18 px, except the Debug log box. Driver buttons are at least 48 px high.
- **Icons**: one small SVG set replaces the emoji and arrow characters (📺 🎧 🏠 ⏮ ⏭ ⛶ ▶ ❚❚ ✕ ▲ ▼), which looked different on each device. Every icon-only button has an `aria-label`; keyboard focus is visible; `prefers-reduced-motion` is respected.
- **Settings**: the sentence that said live streams always open as video is corrected (a live plays at the live edge, as video or as sound only), and the API quota and the Debug log moved into a closed **ขั้นสูง** section.
- New screenshots in `docs/`.

## 1.6.0

The car plays and the phone fills the queue; each gets the screen it needs. This release changes how it behaves; the new look comes in 1.7.0.

- **A mini player keeps playing while you browse.** Leave the player for any other page and the sound carries on in a bar at the bottom (title, ▶/❚❚, ⏭, ✕). Tap the title to return to the full player. ⏭ in the bar doesn't open the full player; when nothing is next the bar closes. Changing driver or logging out stops playback.
- **One row of controls in every mode**: ⏮ −15 ▶ +30 ⏭, at least 64 px (▶ 88 px). The seek bar sits beside the buttons on the car screen and on its own row on a phone, with a bigger handle. The 🏠 button is gone; ← back and the mini player cover it, and the top bar has a **คิว** button with the count.
- **A "ถัดไป" (next) strip** always shows the thumbnail and title of what plays next, and a tap plays it. It refreshes every 5 seconds, so a clip sent from a phone appears.
- **In fullscreen** the controls hide after 4 seconds of play; the first tap only brings them back.
- **Phone screen**: a phone is told by its browser (or a touch screen with a short side under 600 px); **Settings → หน้าจอนี้** overrides it on that device. On a phone, tapping a video adds it to the queue ("เพิ่มในคิวแล้ว · เลิกทำ"), a separate ▶ button plays it, and a phone playing a clip never removes it from the car's queue. Lists are compact rows, and a bottom menu holds หน้าแรก, ค้นหา, คิว (with count) and เพิ่มเติม (channels, playlists, settings, driver).
- **Sending links**: a **วางลิงก์** button reads the clipboard. On Android, install TeslaPlay from Chrome (https only) and use YouTube's **Share → TeslaPlay**; the link is held through the login and the choice of driver. A link with text before it ("Title https://youtu.be/…") is now accepted.
- "✓ ในคิว" on a card is true on every page and goes away when the clip leaves the queue; tapping it removes the clip. Clearing the queue and removing a driver ask inside the page instead of the browser's confirm box.

## 1.5.1

- Log times are in Bangkok time (+07) instead of UTC, in the add-on log and in Settings → Debug log.

## 1.5.0

- A **Queue** tab (คิว) with a box to paste a YouTube link, so a video found on the phone plays next in the car: open TeslaPlay on the phone, pick the same driver, and paste. Every link form works: watch, youtu.be, m. and music., shorts, live.
- Every video card has a **+ คิว** button. The Queue page moves videos up and down, removes them, clears the queue, and plays it from the top. It refreshes every 5 seconds, so a link pasted on the phone shows up in the car.
- When a video ends, the first one in the queue always plays next; with an empty queue it goes on through the list it was opened from, as set in Settings. ⏭ also takes the queue first. A video leaves the queue once it starts.
- The queue is kept on the server for each driver, shared by every device that picked that driver, up to 100 videos.

## 1.4.1

- Includes 1.4.0, which was never published: its image failed a check in the build.
- A car stays logged in as long as it is used at least once every 90 days. Each day it is used pushes the end back to 90 days from then; before, the PIN was asked again 90 days after it was typed, however often the car was used. Logging out in Settings, changing the PIN and `reset_password` still log cars out.

## 1.4.0

- **Login is now a PIN of 4 to 10 digits, on a big numpad.** It logs in by itself as soon as the last digit is typed, with no button to press. A keyboard works too.
- **The old text password is cleared by this update.** Open the app and the setup page asks for a new PIN; every car then logs in once with it. The Google client and drivers are kept. A set `APP_PASSWORD` must now be 4–10 digits.
- **Wrong PIN lockout, per address:** two wrong PINs are free; the 3rd waits 5 minutes, and each further one doubles the wait. More than 10 in a row bans that address for 7 days. A right PIN clears the count. The `reset_password` option also clears bans.
- **Settings:** "change password" is now "change PIN".

## 1.3.5

- A live stream can be heard sound-only (🎧), so it keeps playing while driving, when the YouTube player stops. The server relays the live sound as it airs, and the car plays it like a radio station. It always plays at the live edge, with no seek bar. Play after a pause joins the live again. If the sound stops for 8 seconds, it reconnects by itself, up to 5 times in a row. The "open clips as" setting in Settings now applies to live streams too.

## 1.3.4

- Audio-only starts at once, playing straight from the server. The whole file loads into the car in the background ("กำลังโหลดลงเครื่อง N% (ระหว่างนี้ฟังได้เลย)"), then playback moves onto that copy at the same moment, playing or paused as it was. Before, nothing played until the whole file had loaded.
- Audio-only has a seek bar, the same as the video player: played in red, loaded in grey.

## 1.3.3

- The player has 🏠 หน้าแรก, ⏮ ก่อนหน้า and ⏭ ถัดไป buttons next to ← กลับ. Previous and next follow the list the clip was opened from.
- ← กลับ now returns to the page the clip was opened from, even after several clips played one after another. Before, it went back one clip at a time.

## 1.3.2

- The canvas player loads ahead: 1 minute by default, set in Settings → โหลดล่วงหน้า (30 s to 3 min). Before, it held only about 4 seconds.
- When the connection drops, or nothing arrives for 8 seconds, playback carries on from what is loaded while a new connection joins on at the next keyframe. The picture no longer goes blank.
- If what is loaded runs out, the player waits until 3 seconds are loaded, then plays on, instead of stuttering or starting over.
- The seek bar shows how far ahead is loaded, in grey on the same bar.
- The log records how much each video stream sent and why it ended.

## 1.3.1

- Fixed: audio-only could end by itself and skip to the next video right after switching from video. Audio files are now rewritten so the browser can jump to any time, and an end that comes too early plays on from where it was.
- Switching to audio-only takes the sound from the downloaded video, without asking YouTube again, and carries on from the same moment. Switching back to video carries on too.
- New setting for each driver: open clips as video or as audio only.
- A download that YouTube refuses (HTTP 403) or that drops is tried again by itself, up to 3 times.
- The log shows fewer progress lines, says where a video finished, and notes the audio player's length and start.

## 1.3.0

- New setting **Settings → Video quality**: 720p, 480p or 360p, for when the car's or the home connection is slow. It applies to every driver from the next video opened.

## 1.2.0

- Home page: **Recommended for you** puts the channels each driver watches or likes first, with Shorts in their own section. YouTube's own recommendations aren't available from its API, so the ranking is made by the app from the channels you follow.

## 1.1.2

- yt-dlp now keeps updating itself at start-up when only audio-only mode is turned off, since the video player uses it too.

## 1.1.1

- Fixed: skipping or dragging the progress bar could stall and restart over and over, and left picture and sound a few seconds apart.
- New setting for each driver: when something ends, play the next one or return to the home page. By default video returns home and audio-only goes on.

## 1.1.0

- Driver profiles: each driver signs in with their own YouTube account and picks it when the app is opened. The existing sign-in becomes the first profile.
- Both the add-on's Log tab and the app's debug log now show what is downloading, its progress, and what is playing.
- Fixed: videos with little movement could lose sound and stall; the next video did not start when one finished.
- An expired Google sign-in now asks you to reconnect instead of showing the app's login screen.

## 1.0.0

- First release as a Home Assistant add-on.
