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

Then, You need to open a brower tab and press `F12` to open `Inspect`. Click on the `Network` tab and reload the website.

look for `remained` request.

Right click on it and choose `Copy` -> `Copy as cURL` and paste it on extension's preference window.

<img src="assets/screen_shot2.png" width="300" title="MyShatelMobileStatus" alt="MyShatelMobileStatus"/>
