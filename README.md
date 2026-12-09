# My ShatelMobile Status

This gnome extension shows your remained internet traffic and expire date of ShatelMobile package.

# ScreenShots

<img src="assets/screen_shot1.png" width="400" title="MyShatelMobileStatus" alt="MyShatelMobileStatus"/>

# How to use

Download and install the latest release bundle:

```bash
curl -L -o my-shatelmobile-status@benyaamin.com.shell-extension.zip \
  https://github.com/amirkazemzade/MyShatelMobileStatus/releases/latest/download/my-shatelmobile-status@benyaamin.com.shell-extension.zip
gnome-extensions install --force my-shatelmobile-status@benyaamin.com.shell-extension.zip
```

**Note for Wayland users:** GNOME Shell on Wayland does not automatically detect newly installed extensions. Before enabling the extension, you must **log out of your current GNOME session and log back in** for the shell to recognize it.

Enable the extension:

```bash
gnome-extensions enable my-shatelmobile-status@benyaamin.com
```

### Development

- `make pack` — build the `.shell-extension.zip` bundle in `dist/`
- `make install` — pack and install the extension locally via `gnome-extensions install --force`
- `make debug` — pack, install, and launch a nested GNOME Shell devkit session (`dbus-run-session -- gnome-shell --devkit --wayland`; requires `mutter-devkit`)
- `make clear-data` — reset all saved extension settings and tokens (`dconf reset -f /org/gnome/shell/extensions/MyShatelMobileStatus/`)
- `make clean` — remove the `dist/` build directory

Open [ShatelMobile](https://my.shatelmobile.ir/) website, Login.

Then, open a browser tab and press `F12` to open `Inspect`. Click on the `Network` tab, filter to `Fetch/XHR`, and reload the `/remained?tab=internet` page.

1. Look for the `getSubscriptionProfileFiltered` request. Right-click on it, choose `Copy` -> `Copy as cURL`, and paste it into **Profile Request (cURL)** in the extension's preferences window.
2. *(Recommended for 30-day auto-refresh)* Also look for the `token/refresh` request, `Copy as cURL`, and paste it into **Refresh Request (cURL)**. Without this, the access token expires every 24 hours.

<img src="assets/screen_shot2.png" width="300" title="MyShatelMobileStatus" alt="MyShatelMobileStatus"/>
