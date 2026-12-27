# Herald for Gladys Assistant

Show notifications, questions and live cameras on your TV from your
[Gladys Assistant](https://gladysassistant.com) scenes, with
[Herald](https://github.com/iwinties/herald).

- **Notifications** with an icon or picture and up to two buttons
- **Questions** your scene waits on, answered with the TV remote
- **Web pages** from your network or the internet
- **Cameras**: live (RTSP, HLS, WebRTC, MJPEG or snapshots), up to 16 on a wall or in turn,
  the tours saved on the TV, or the last picture of a Gladys camera
- **Statuses** that stay in a corner of the screen, with a countdown or a button
- **Quick Controls**: tiles in the HUD of the TV with the state of your devices, that the
  remote can press
- **Speech and sounds** through the TV, with a notification or alone, also with the voice of
  Gladys
- **Triggers** for TV buttons, statuses, Quick Controls, remote keys, a closed notification
  and the app that opens
- **Themes**: choose how each TV shows its messages, per category if you like, or bring
  your own from Herald Design Studio
- **Categories**: set the icon, the color, the duration and the place of a doorbell, an
  alarm or a reminder once, for every TV
- **Herald Pro**: one household key turns it on for every TV
- **Dashboard widget** to send a message to a TV, silence it, change its theme, or delete a
  theme of yours
- **TV device** with the state of the screen, Do Not Disturb and the theme, and what the TV
  plays, its volume and its apps, also in the **Music** widget of Gladys
- **Settings of Herald** on the same device: clock, HUD, screen dim, announcement volume and
  chime, viewing mode
- **Turn the TV on** from a scene or for a notification, over the network for Samsung and LG
- **Recipes** in the guide: nine scenes to build, field by field, from the doorbell to a light
  on the TV's Quick Controls

Most of this works with Herald Free. Herald Pro on the TV is needed for web pages, starting,
pausing and resuming camera tours, cameras that change by themselves, the remote key trigger,
opening apps and controlling the TV, and lifts the limits of Herald Free: 3 statuses, 2 Quick
Controls, 2 answers, 4 cameras on a page and 3 themes of your own per TV. A TV that has had
Herald since before version 0.11.0 (0.4.0 on Samsung, 0.2.0 on LG) keeps its older, higher
limits, and its cameras also change by themselves.

Requires Gladys 5.3 or newer and Herald on the TV. Setup and usage:
[English](docs/en.md) · [Français](docs/fr.md). To put Herald on a Samsung or LG TV from
Gladys, see [Herald Installer](https://github.com/iwinties/gladys-herald-installer).

## Security

The TV has a self-signed certificate. When you pair it, you compare its
fingerprint on both screens, and the integration then checks the TV's public key
on every connection before sending anything. Access tokens stay in the
integration's `/data` volume, readable by the integration only, and are never
logged or sent to Gladys. The addresses of saved cameras are kept the same way.

The integration talks to your TVs only. The one exception is the import of a theme by its
short code: it asks `herald.tbrkr.co` for that code, and sends nothing else.

Gladys searches the network and sends the Wake-on-LAN packets, because the integration has no
access to the network of the house from its container. To turn on a Samsung or LG TV, the
integration learns its hardware address from an SSDP search, and only takes the one found at
the IPv4 address where the paired TV just answered with its pinned key. Neither SSDP nor the
address table behind it proves who is there: at worst, a device that takes over the address of
the TV at that moment is woken in its place. A Wake-on-LAN packet is a broadcast on the local
network, holds nothing but that hardware address, and gives no access to the TV.

Texts sent by a TV, such as the name of an app, are cut and cleaned before they reach a scene.
An error or a log only repeats messages of Herald that the integration knows.

## Development

```bash
npm install
npm test               # needs openssl, for the fake TV's certificate
npm run lint
npm run format:check
```

Check manifest changes with the
[store validator](https://github.com/GladysAssistant/integration-store).

| File                 | Role                                               |
| -------------------- | -------------------------------------------------- |
| `src/app.js`         | Connects the handlers to the Gladys SDK            |
| `src/herald.js`      | HTTPS client with the pinned TV identity           |
| `src/tvs.js`         | Discovery, pairing, address changes and TV devices |
| `src/features.js`    | The controls of a TV device, and their settings    |
| `src/television.js`  | What the TV plays, its volume and its apps         |
| `src/power.js`       | Turns a TV on, over the network when needed        |
| `src/stream.js`      | Follows each TV: button presses, screen, settings  |
| `src/cameras.js`     | Saved cameras, addresses and pictures              |
| `src/scenes.js`      | Scene actions and the button trigger               |
| `src/statuses.js`    | Statuses and Quick Controls                        |
| `src/queue.js`       | Keeps the work on one TV in order                  |
| `src/widget.js`      | Dashboard widget: messages, Do Not Disturb, themes |
| `src/themes.js`      | Themes of a TV, and their import from Studio       |
| `src/categories.js`  | What each category gives its cards on a TV         |
| `src/license.js`     | Gives the TVs the Herald Pro key                   |
| `src/manifest.js`    | Reads the words of the forms from the manifest     |
| `src/camera-test.js` | Shows a camera on a TV and explains a failure      |
| `src/store.js`       | Saves the TVs, the cameras, the imports, the key   |

Releases run from the **Release** workflow, which updates the version, the
changelog and the image tag. The first one is a `minor` release, 0.1.0.

## License

[Apache-2.0](LICENSE)
