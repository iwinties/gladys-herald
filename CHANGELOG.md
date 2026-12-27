# Changelog

## [Unreleased]

### Added

- **Theme** on each TV device: a list of the themes that TV has, to choose from a dashboard
  or a scene. Add it to a TV you already have with **Update** in the Discovery tab.
- **Change the theme** in the widget, for all the messages of a TV or for one category.
- **Category** on the notification, question and camera scene actions: the card takes the
  theme and the color of that category on the TV.
- **Delete a theme** in the widget, for the themes that do not come with Herald.
- **Import a theme from Design Studio** in the Configuration tab, with its design code or
  the short code of the gallery.
- **Edit a category** in the Configuration tab: the icon, the color, the duration, the
  position, the size and the sound of a category, on one TV or on all of them.
- **Activate Herald Pro** in the Configuration tab: one household key for every TV. The
  integration keeps it for the TVs paired later.
- What each TV plays, its volume, its apps and a **Turn on** button on its device. The
  **Music** widget of Gladys shows and controls it. Changing anything needs Herald Pro. Use
  **Update** in the Discovery tab on a TV you already have.
- The settings of Herald on the device of each TV: clock, HUD, screen dim, announcement volume
  and chime, video decoder, when the clock and the statuses show, and the viewing mode (Pro).
- **Turn on** in **Control the TV**: the scene waits until the screen is on. Samsung and LG
  TVs are woken over the network.
- The priority **Critical, and turn the screen on** for a notification. Android TV and Fire TV
  need no Pro for it.
- **Detail** and **Button** on a status: a second line, and a press that starts a scene.
- **Show a Quick Control on TV**: a tile in the HUD with the state, the text and the level that
  a scene gives it.
- The **Status or Quick Control pressed on TV** trigger.
- **Show and say a notification on TV**: shown while the TV says it.
- **Show a web page on TV** (Pro).
- **Answer 3** in **Ask a question on TV** (Pro).
- **Show many cameras on TV**: up to 16 saved cameras on a wall with pages, one after the other
  (Pro), or one at a time with the remote.
- **Run a camera tour on TV** (Pro): starts, stops, pauses or steps through a tour saved on the
  TV.
- The **TV notification closed** trigger, with the reason, and **App opened on TV**.

- **Recipes** in both guides: nine scenes to build in Gladys, field by field.

### Changed

- **Control playback on TV** is now named **Control the TV**.
- **Remove a status from TV** also removes Quick Controls, and is named after both.
- **Show a notification on TV** has **Category** in place of **Duration**, because Gladys
  allows ten fields. A notification now stays as long as its category says: 10 seconds in
  General, until dismissed in Alarm. A scene that set a duration keeps working without it.
- A refusal for Herald Pro now says where to activate it.

## [0.2.0] - 2026-12-26

### Added

- Dashboard widget **Message on TV**: send a message to a TV, or to all of them, and turn Do
  Not Disturb on or off.
- **Test a camera** in the Configuration tab: shows the camera on the TV, and says why it
  does not play.

### Changed

- The errors of the Configuration tab are only in your language, and show in red.
- An empty field is asked for in plain words, instead of `fields.name: required`.
- The test notification says why the TV did not show it.
- The guides explain why **Announce** speaks, and how to show a text.

## [0.1.0] - 2026-12-22

### Added

- Pair Herald TVs, found automatically or by address.
- Scene actions: notifications, questions, cameras, statuses, speech, sounds, apps and playback.
- Saved cameras, so that scenes only need their name.
- Show the last picture of a Gladys camera.
- Scene triggers: TV button pressed, and TV remote key pressed.
- TV device: screen, Do Not Disturb, and a speaker for the spoken messages of Gladys.

[Unreleased]: https://github.com/iwinties/gladys-herald/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/iwinties/gladys-herald/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/iwinties/gladys-herald/releases/tag/v0.1.0
