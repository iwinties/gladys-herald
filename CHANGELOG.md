# Changelog

## [Unreleased]

## [0.3.1] - 2027-01-02

### Changed

- Compact integration manifest under the Gladys store size limit.
- Added feedback, bug-report, and Herald Pro links to the documentation.

## [0.3.0] - 2026-12-27

### Before you update

**Show a notification on TV** has no **Duration** field any more. Gladys allows ten fields per
action, and **Category** took its place. Your scenes keep running, but their duration is no longer
sent:

- A notification stays as long as its category says on the TV. Without a category that is
  General: 10 seconds, unless you changed it.
- One that was set to stay until it is dismissed now leaves by itself.

To choose a duration again, pick a **Category** in the action and give that category a duration
with **Edit a category** in the Configuration tab.
[How long a category stays](docs/en.md#how-long-a-category-stays). Cameras, questions and web
pages keep a duration of their own.

### Added

- **Themes.** Each TV lists its themes. Choose one from a dashboard, a scene or the widget, for
  the whole TV or for one category. Import a theme from Design Studio with its code, and delete
  the ones you no longer want.
- **Categories.** Notifications, questions and cameras take a **Category**, with its theme and
  color on the TV. **Edit a category** sets its icon, color, duration, position, size and sound,
  on one TV or on all of them.
- **Herald Pro.** Enter one household key in the Configuration tab and every TV gets it,
  including the ones you pair later.
- **The TV as a device.** What it plays, its volume, its apps and the settings of Herald. The
  **Music** widget of Gladys controls it (Pro). **Turn on** wakes Samsung and LG TVs over the
  network.
  On an LG TV, if someone uses the remote in the ten seconds after a **Mute** from Gladys, the
  next press in Gladys can go the wrong way once.
- **Quick Controls, and statuses with a button.** Put a tile in the HUD of the TV or a button on
  a status, and start a scene when someone presses it.
- **More to show.** A notification that the TV also says aloud, a web page (Pro), a third answer
  to a question (Pro), up to 16 cameras on a wall or one after the other, and camera tours.
- **More triggers.** A notification closed, with the reason. An app opened on the TV. A status
  or a Quick Control pressed.
- **Wake the screen** for a critical notification, without Pro.
- **Recipes.** Nine scenes to build in Gladys, field by field, in both guides.

On a TV you already have, press **Update** in the Discovery tab to get the new device features.

### Changed

- **Control playback on TV** is now **Control the TV**. **Remove a status from TV** also removes
  Quick Controls, and is named after both.
- A refusal for Herald Pro says where to activate it.
- A number a TV would refuse is named with its field before anything is sent.
- The **Title** that the triggers give is cut at 120 characters, as on the TV.
- A message of the widget is never read aloud.

The limits named in the forms and the guides are those of Herald Free today. A TV that has had
Herald since before version 0.11.0 (0.4.0 on Samsung, 0.2.0 on LG) keeps its older, higher ones.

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

[Unreleased]: https://github.com/iwinties/gladys-herald/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/iwinties/gladys-herald/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/iwinties/gladys-herald/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/iwinties/gladys-herald/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/iwinties/gladys-herald/releases/tag/v0.1.0
