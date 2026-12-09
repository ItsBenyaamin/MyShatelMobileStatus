# My ShatelMobile Status

This gnome extension shows your remained internet traffic and expire date of ShatelMobile package.

# ScreenShots

<img src="assets/screen_shot1.png" width="400" title="MyShatelMobileStatus" alt="MyShatelMobileStatus"/>

# How to use

Clone the repository(copy the exact command):

```bash
git clone https://github.com/ItsBenyaamin/MyShatelMobileStatus.git ~/.local/share/gnome-shell/extensions/my-shatelmobile-status@benyaamin.com/

```

**Note for Wayland users:** GNOME Shell on Wayland does not automatically detect newly placed extension folders. Before enabling the extension, you must **log out of your current GNOME session and log back in** for the shell to recognize it.

Enable the extension:

```bash
gnome-extensions enable my-shatelmobile-status@benyaamin.com

```

Open [ShatelMobile](https://my.shatelmobile.ir/) website, Login.

Then, open a browser tab and press `F12` to open `Inspect`. Click on the `Network` tab, filter to `Fetch/XHR`, and reload the `/remained?tab=internet` page.

1. Look for the `getSubscriptionProfileFiltered` request. Right-click on it, choose `Copy` -> `Copy as cURL`, and paste it into **Profile Request (cURL)** in the extension's preferences window.
2. *(Recommended for 30-day auto-refresh)* Also look for the `token/refresh` request, `Copy as cURL`, and paste it into **Refresh Request (cURL)**. Without this, the access token expires every 24 hours.

<img src="assets/screen_shot2.png" width="300" title="MyShatelMobileStatus" alt="MyShatelMobileStatus"/>
