UUID := my-shatelmobile-status@benyaamin.com
DCONF_PATH := /org/gnome/shell/extensions/MyShatelMobileStatus/
DIST_DIR := dist
BUNDLE := $(DIST_DIR)/$(UUID).shell-extension.zip

.PHONY: pack install debug clear-data clean

pack:
	@./scripts/pack.sh $(DIST_DIR)

install: pack
	gnome-extensions install --force $(BUNDLE)
	@echo "Installed $(UUID). Note: on Wayland, log out and log back in to reload GNOME Shell."

debug: install
	@if [ ! -x /usr/libexec/mutter-devkit ]; then \
		echo "Error: /usr/libexec/mutter-devkit not found."; \
		echo "Install the mutter-devkit package (e.g. 'sudo dnf install mutter-devkit' on Fedora or 'sudo apt install mutter-devkit' on Debian/Ubuntu)."; \
		exit 1; \
	fi
	ADW_DISABLE_PORTAL=1 GTK_A11Y=none dbus-run-session -- gnome-shell --devkit --wayland

clear-data:
	dconf reset -f $(DCONF_PATH)
	@echo "Cleared extension settings at $(DCONF_PATH)"

clean:
	rm -rf $(DIST_DIR)
