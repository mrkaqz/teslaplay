# Changelog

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
