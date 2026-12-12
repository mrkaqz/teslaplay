# Changelog

## 1.1.1

- Fixed: skipping or dragging the progress bar could stall and restart over and over, and left picture and sound a few seconds apart.
- When a video finishes the app returns to the home page. Audio-only mode still goes on to the next track.

## 1.1.0

- Driver profiles: each driver signs in with their own YouTube account and picks it when the app is opened. The existing sign-in becomes the first profile.
- Both the add-on's Log tab and the app's debug log now show what is downloading, its progress, and what is playing.
- Fixed: videos with little movement could lose sound and stall; the next video did not start when one finished.
- An expired Google sign-in now asks you to reconnect instead of showing the app's login screen.

## 1.0.0

- First release as a Home Assistant add-on.
