# Security

## What Toran protects, and how

Toran is built for one household that trusts everyone in it.

- **One shared passcode.** Every request for data or photos needs a cookie that is only issued for the right passcode. The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` when served over https.
- **Guessing is slowed.** Eight wrong tries from one address lock that address out for ten minutes. Choose a long passcode anyway (`TORAN_CODE`).
- **The page is locked down.** A content security policy limits the page to its own files and its own server. Framing is refused. Search engines are asked not to index.
- **The service is boxed in.** With `deploy/install.sh` the server runs as its own user with no login, can write only to its data folder, and listens only on localhost behind your https proxy.
- **Stored text is escaped** before it is shown, and stored colors and times are checked against a strict format.
- **Photos lose their hidden details.** Pictures are re-encoded before they are stored, which drops camera, date and location data.

- **It only reaches out if you ask it to.** With weather off (the default), the server makes no outside connections. With weather on, it contacts Open-Meteo with the place you chose, never with household data. See the README's Weather section.

## What it does not protect

- **Everyone signed in is an admin.** There are no accounts, roles or read-only mode. A signed-in device can change or erase everything.
- **No encryption at rest.** `toran.json`, the photos and `passcode.txt` are plain files in the data folder. Protect the server and its backups.
- **No transport security of its own.** Toran speaks plain http. You must put https in front of it before using it over the internet.
- **The import folder trusts what you put in it.** Pictures copied into `import/` are opened by ImageMagick on the server. Only put your own pictures there, and keep ImageMagick updated.
- **No audit.** The code has not had an independent security review.

Do not store passwords, door codes, financial details or anything else you would not write on a kitchen whiteboard.

## Before you publish your own copy

- Never commit the `data/` folder. It holds your passcode, the cookie secret, your household's data and your photos. The included `.gitignore` excludes it.
- Do not put a real passcode in `deploy/toran.service` in a public repository.

## Reporting a problem

Please report security problems privately through the repository's **Security > Report a vulnerability** page on GitHub, not in a public issue. Include what you did, what happened, and what you expected.
