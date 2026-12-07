# Toran

A household board for an old tablet. Hang a retired Fire tablet (or any old tablet with a browser) on the wall and it shows the time, today's schedule, chores, the meal plan, the grocery list and family notes. Everyone edits from their phone, and every screen updates within a few seconds.

Toran is one small Node server and one HTML file. It has no packages to install, no build step and no accounts with anyone else. (One optional extra: ImageMagick, if you want to import photos from a folder.) Your data stays on your own server.

The name comes from the *toran*, the garland of marigolds and mango leaves hung over a doorway to welcome people home. The look follows from that: sandalwood paper, clove-brown ink, and saffron, chili, turmeric and curry-leaf green for accents, with a lamp-lit dark version at night.

![Home screen on a tablet](docs/home-tablet.png)

| Night colors | Phone |
| --- | --- |
| ![Home screen in night colors](docs/home-night.png) | ![Home screen on a phone](docs/home-phone.png) |

> **Status: early.** Toran has been tested in desktop Chrome at tablet and phone sizes. It has not yet been verified on a wide range of real tablets. Expect rough edges and please report them.

## Features

- **Home**: a photo across the top that changes every 30 minutes, a big clock, today's events with the current one marked, what is coming up, today's menu, chores and to-dos that are due, the grocery count, and pinned notes.
- **Calendar**: month view, per-person colors, repeating events (daily, weekly, every 2 weeks, monthly, yearly).
- **To do**: a quick-add list with owner and due date, plus chores that repeat daily or weekly and take turns between people.
- **Meals**: a week plan, a recipe book, and one tap to put the week's ingredients on the grocery list without duplicates.
- **Grocery**: a shared list. Tap to check off, then clear what is checked.
- **Notes**: shared notes. Pinned ones show on Home.
- **Weather (optional)**: the temperature, wind and a three-day forecast beside the clock, in °F and mph or °C and km/h. Off until you turn it on in Settings and choose your town.
- **Photos**: add them from any phone, or copy thousands into a folder on the server. They are shown across the top of Home and by the photo frame when a screen is idle. The library can hold 10,000 without slowing the tablet.
- **Go dark and wake on motion**: the screen can go black when the room is empty and come back when someone walks up, using the tablet's front camera. Frames are compared inside the browser and never stored or sent.
- **Passcode**: always on. Each device enters it once.
- **Works offline for a while**: changes made while the server is unreachable are kept on the device and sent when it is back.

## Quick start

You need Node.js 16 or newer.

```
git clone <this repo>
cd toran
node server.js
```

Open `http://localhost:8080`. On first start Toran prints a household passcode and saves it in `data/passcode.txt`.

To look around without a server, open `public/index.html` directly in a browser. It runs on that one device with sample data.

## Settings

All optional, set as environment variables.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `TORAN_CODE` | made for you | Household passcode. Use a long one. |
| `TORAN_DATA` | `./data` | Where data, photos and backups live |
| `TORAN_MAX_PHOTOS` | `10000` | How many photos the server keeps |
| `TORAN_HOST` | all addresses | Set to `127.0.0.1` behind a reverse proxy, so the proxy is the only way in |
| `TORAN_PROXY` | off | Set to `1` behind a reverse proxy, so wrong passcode tries are counted per visitor |

## Hosting

Run Toran behind **https**. Browsers only allow the camera (for wake on motion) on an https address, and the passcode cookie should never travel in the clear.

### On a Linux server

1. Point a hostname at the server.
2. Copy this folder to the server, then as root:
   ```
   sh deploy/install.sh
   ```
   This installs Toran as a systemd service that starts on boot, listens only on `127.0.0.1:8787`, runs as its own unprivileged user, and keeps data in `/var/lib/toran`. It prints the passcode at the end.
3. Put a web server in front:
   - **nginx**: use `deploy/nginx.conf`, then `certbot --nginx -d your.host.name`.
   - **Caddy**: use `deploy/Caddyfile`. Caddy gets the certificate itself.

Run `sh deploy/install.sh` again to update. Data is untouched.

### A second household on the same server

One server can run several households that know nothing of each other:

```
sh deploy/install.sh grandma
```

That creates a second service (`toran-grandma`) with its own system user, data folder (`/var/lib/toran-grandma`), passcode and port, and prints the port. Give it its own host name by adding another block to your web server (copy `deploy/nginx.conf` or `deploy/Caddyfile`, change the host name and the port). Use a separate host name for each household, not a sub-path of the same one, or their sign-ins will collide.

The households share the program and the server's disk and nothing else. Neither can read the other's data, and each passcode opens only its own board. Whoever administers the server can read every household's files, so tell the other household that.

### With Docker

```
docker build -t toran .
docker run -d --name toran --restart unless-stopped -p 8080:8080 -v toran-data:/data toran
docker logs toran    # shows the passcode
```

Keep `/data` on a volume, or everything is lost when the container is replaced. Put an https reverse proxy in front before exposing it beyond your own network.

## Setting up a wall tablet

Open your Toran address in the tablet's browser, enter the passcode, then go to **Settings > This screen**. These choices are kept per device, so phones are not affected.

1. **When nobody is around**: **Go dark**, or **Photos** for a photo frame.
2. **After**: how long to wait.
3. **Wake on motion**: turn it on and allow the camera.

A touch always wakes the screen. Motion wake needs some light in the room.

Keep the tablet plugged in and set its own screen timeout to "never" (on Fire tablets: Developer Options > Stay awake).

**About "dark".** A web page cannot switch a tablet's backlight off. **Go dark** paints the screen black and keeps watching for motion. For a screen that truly powers off, a kiosk browser that controls the display, such as Fully Kiosk Browser on Android and Fire tablets, can do it with its own motion detection. In that case leave **When nobody is around** on **Stay on**.

### Photos

Photos are stored on the server and shared with every screen. Add them from a phone in **Settings > Photos > Add photos**. Each is shrunk to screen size before it is sent, and a wall tablet shows them within a few seconds.

Home shows one photo across the full top of the screen. Each screen draws its own at random and changes it every 30 minutes. The photo frame cycles through all of them. A screen can hide the top photo in **Settings > This screen**.

**Adding thousands at once.** Copy pictures into the `import` folder inside the data folder on the server (with the install script that is `/var/lib/toran/import`), for example:

```
rsync -av ~/Pictures/family/ root@your.server:/var/lib/toran/import/
```

Within half a minute Toran starts working through them, about one or two a second. Each picture is shrunk to screen size, has its hidden details removed (camera, date, location), joins the library, and is **deleted from the import folder**. So copy your pictures there; do not move your only copies. Subfolders are fine. JPEG, PNG, WebP and HEIC are read. Anything that cannot be read is moved to `import/failed`. Settings > Photos shows how many are still waiting.

Folder import needs ImageMagick on the server: `apt install -y imagemagick`. Whether iPhone HEIC files work depends on how that ImageMagick was built; if they land in `import/failed`, convert them to JPEG first. Adding photos from a phone needs nothing extra.

The library holds up to 10,000 photos (`TORAN_MAX_PHOTOS`). Screens never download the list. They ask the server for a random photo, so a large library does not slow the tablet. At screen size, 10,000 photos take very roughly 3 to 5 GB of disk.

## Weather

Weather is off until someone turns it on in **Settings > Weather** and picks a town. Toran's server then asks [Open-Meteo](https://open-meteo.com), a free weather service that needs no account or key, for that place's forecast, at most every 15 minutes. The screens never contact Open-Meteo themselves; they ask your Toran server.

What leaves your server: the town name you type when searching, and then the chosen place's coordinates (rounded to about 100 m) with each forecast request. Nothing about your household is sent. Turn it off in the same place to stop all of it. Open-Meteo's free service is for non-commercial use.

## Security

Read [SECURITY.md](SECURITY.md) before putting Toran on the internet. In short:

- One shared passcode protects everything. Anyone who has it, or who holds a signed-in device, can read, change and erase the household's data. There are no per-person accounts or roles.
- Eight wrong passcode tries from one address lock that address out for ten minutes.
- The server sends a strict content security policy, refuses framing, and asks search engines not to index it.
- Toran has not had an independent security review. Keep the data you put in it to the kind you would write on a kitchen whiteboard.

## How it works

- Data is one JSON file, `toran.json`, in the data folder. One backup a day is kept for a week. Photos are JPEGs in `photos/` and are not part of that backup, so back up the data folder yourself.
- Each device asks the server for changes every four seconds. If two people edit the same item, the later save wins.
- The app is plain ES5 with flexbox and bundled fonts, so browsers from roughly 2017 onward should run it.

## Not built

Calendar feeds from Google or iCloud, per-person logins, a read-only display mode, and push reminders.

## License

Toran is released under the [MIT License](LICENSE).

The bundled typefaces, Rozha One and Hind by Indian Type Foundry, are under the SIL Open Font License 1.1. See [FONT-LICENSES.txt](FONT-LICENSES.txt).

Toran is an independent project. It is not affiliated with or endorsed by Amazon, the makers of Fully Kiosk Browser, or any other company named here. Product names belong to their owners.
