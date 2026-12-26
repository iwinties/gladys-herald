# Herald

[Herald](https://github.com/iwinties/herald) shows notifications, questions and
cameras on top of what your TV is playing. This integration lets your Gladys
scenes use it. Everything stays on your local network.

You need Herald on each TV, and a Gladys that can reach the TV on port 7979. For
Samsung and LG TVs, the
[Herald Installer integration](https://github.com/iwinties/gladys-herald-installer)
puts Herald on the TV for you.

## Pair a TV

1. Turn the TV on and open Herald on it once.
2. In the **Configuration** tab, click **1. Show a pairing code**. Leave the
   address empty to let Gladys find the TV. If it finds none, enter the address
   of the TV, for example `192.168.1.20`.
3. Compare the 16 characters shown by Gladys with those on the TV. If they
   differ, stop: another device answered.
4. Enter the 6-digit code with **2. Enter the code**, within two minutes.
5. Add the TV from the **Discovery** tab, so you can pick it in your scenes.

If the TV cannot show a code over other apps, open the pairing code in Herald on
the TV, then continue with step 4.

## On your dashboard

Edit a dashboard and add the **Message on TV** widget of Herald. It shows whether each TV
is on, sends it a message, and turns Do Not Disturb on or off.

Choose a TV in the settings of the widget, or leave it empty to use every paired TV. With
several TVs, you then pick one for each message. With a single TV, there is nothing to
pick.

A message is shown on the screen, not spoken. While Do Not Disturb is on, the form has one
more box to show the message anyway.

## In your scenes

| Action                             | What it does                                                 |
| ---------------------------------- | ------------------------------------------------------------ |
| **Show a notification on TV**      | A title, a message, an icon or picture, and up to 2 buttons  |
| **Ask a question on TV**           | Waits up to 110 seconds for an answer                        |
| **Show a camera on TV**            | Plays a live camera, or shows a picture                      |
| **Show several cameras on TV**     | Up to 4 live cameras side by side                            |
| **Show a status on TV**            | A small line in a corner, with a countdown if you want       |
| **Remove a status from TV**        | One status by its name, or all of them                       |
| **Speak on TV**                    | Says a text with the voice of the TV                         |
| **Play a sound on TV**             | Plays a sound from its address                               |
| **Stop the sound of Herald on TV** | Stops the voice or the sound                                 |
| **Dismiss TV notifications**       | Removes the notifications and cameras that Gladys is showing |
| **Open an app on TV** (Pro)        | By its name on the TV, its package, or a link                |
| **Control playback on TV** (Pro)   | Play, pause, next and so on                                  |

Leave **TVs** empty to use every paired TV. If one TV is off, the others still
get the notification.

Actions marked Pro need [Herald Pro](https://herald.tbrkr.co/#pro) on the TV. Without
it, a TV also shows 3 statuses at most.

### Use an answer

**Ask a question on TV** returns an **answer number**: 1 or 2, and 0 when nobody
answered. Add **Condition on variables** after it, and compare this number.

### React to the remote

- **TV button pressed** starts a scene when someone presses a button of a notification
  or a camera. Type the exact text of the button to react to that one only. A press is
  ignored if Gladys lost contact with the TV for more than a minute, or if the
  integration restarted since the notification was sent.
- **TV remote key pressed** (Pro) starts a scene from a key of the remote. Learn the key
  in Herald on the TV first, and let it send an event. Some TVs need the
  [Herald Remote Keys add-on](https://github.com/iwinties/herald/blob/main/docs/SETUP.md#herald-remote-keys-add-on).

## Cameras

### Live cameras

The TV plays the camera itself, so it must be able to reach the address of the camera.

1. In the **Configuration** tab, use **Save a camera**: a name, the address, and its
   type.
2. In your scenes, type this name as the **Camera**.

The address and its password then stay in the integration. You can also type an address
in the scene, but everyone who can edit your scenes can read it.

| Type                        | Example of address                          |
| --------------------------- | ------------------------------------------- |
| **RTSP, HLS or video file** | `rtsp://user:password@192.168.1.30/stream`  |
| **WebRTC (WHEP)**           | `http://192.168.1.30:8889/camera/whep`      |
| **MJPEG**                   | `http://user:password@192.168.1.30/mjpeg`   |
| **Refreshed snapshot**      | `http://user:password@192.168.1.30/picture` |

### The cameras of Gladys

Gladys does not share the live video of its cameras with integrations, but a scene can
send their last picture:

1. Add the action **Get device value**, and choose the **Image** of the camera.
2. After it, add **Show a notification on TV** or **Show a camera on TV**.
3. In **Picture** or **Camera**, insert the variable of the camera, then change
   `last_value` to `last_value_string`. For example `{{0.0.last_value_string}}`.

This is the last picture Gladys has saved, not a new one: its age depends on how often
Gladys refreshes the camera. **It is also sent when the camera is turned off in Gladys**,
as it was before.

### Test a camera

In the **Configuration** tab, **Test a camera** shows a saved camera on the TV for about 10
seconds, then says whether the TV played it. If it did not, it gives the reason and what
the TV knows of the video. The address of the camera is not part of this answer, so you can
copy it when you ask for help.

If the picture comes late or stops on an LG TV, set the key frame interval (also named
I-frame or GOP) to 1 or 2 seconds in the settings of the camera. With 10 seconds, the live
view fails.

## The TV device

Each TV has:

- **Screen**: on or off. A TV that does not answer is shown as off.
- **Do Not Disturb**: turn it on or off from Gladys. Only critical notifications are then
  shown.
- **Speaker**: lets the TV be chosen in the Gladys action **Talk on a speaker**, which uses
  the voice of Gladys. It needs Gladys Plus or a text-to-speech integration. The volume of
  this action is not used.

The **Announce** button that Gladys shows for the speaker makes the TV talk: Gladys only
gives Herald the sound, not the text. To show a text, use the **Message on TV** widget or
the scene action **Show a notification on TV**. While Do Not Disturb is on, the TV refuses
the announcement, and Gladys says that the device may be unreachable.

Gladys gives these three controls one name for all languages, in English. You can rename
them where the **Devices** widget is edited.

## Problems

- **No new TV found**: open Herald on the TV and try again, or enter the address by
  hand. A TV on another network or VLAN is not found automatically.
- **The TV did not answer**: check that the TV is on and that Herald is running.
- **The TV no longer accepts Gladys**: Gladys was removed in Herald. Pair again.
- **A camera stays black**: the TV must reach the camera, and support its video. Try
  another type: MJPEG and snapshots work on every TV.
- **A camera shows for a moment, then "Live view unavailable"**: update Herald on the TV,
  then use **Test a camera** to read the reason.
- **The camera is empty**: the variable must end with `last_value_string`.
- **Nothing appears**: Herald skips notifications when the screen is off, and in
  Do Not Disturb unless the priority is critical. A new notification can also wait
  for the previous one to leave the screen.
