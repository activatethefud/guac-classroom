#!/bin/sh
# What a session looks like: the light Arc theme and Papirus icons, a NASA photograph
# wallpaper of its own, and the classroom's launchers on the desktop.
#
# Runs at every container start, before the X session, and only writes the
# session user's own files — idempotent, and a bind-mounted home that predates
# an image change picks the new look up too.
set -u

WP=${WALLPAPER:-/usr/share/backgrounds/class/city.jpg}
[ -f "$WP" ] || WP=/usr/share/backgrounds/class/city.jpg
CONF="$HOME/.config/xfce4/xfconf/xfce-perchannel-xml"
mkdir -p "$CONF" "$HOME/Desktop"

# The GTK theme and the icon theme (Xfce reads these before anything draws).
cat > "$CONF/xsettings.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>

<channel name="xsettings" version="1.0">
  <property name="Net" type="empty">
    <property name="ThemeName" type="string" value="Arc"/>
    <property name="IconThemeName" type="string" value="Papirus"/>
  </property>
  <property name="Xft" type="empty">
    <property name="Antialias" type="int" value="1"/>
    <property name="HintStyle" type="string" value="hintslight"/>
    <property name="RGBA" type="int" value="1"/>
  </property>
</channel>
EOF

# The window manager's own theme (title bars, buttons).
cat > "$CONF/xfwm4.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>

<channel name="xfwm4" version="1.0">
  <property name="general" type="empty">
    <property name="theme" type="string" value="Arc"/>
    <property name="title_alignment" type="string" value="center"/>
    <property name="button_layout" type="string" value="O|HMC"/>
    <property name="double_click_action" type="string" value="maximize"/>
    <property name="workspace_count" type="int" value="1"/>
  </property>
</channel>
EOF

# The wallpaper, on every workspace the desktop file knows about (each session
# gets a different one from WALLPAPER).
if [ -f "$CONF/xfce4-desktop.xml" ] && grep -q last-image "$CONF/xfce4-desktop.xml"; then
	# One sed per line that carries the property, whatever the attribute order:
	# a file with several monitors/workspaces (and values from an older look)
	# ends up all on $WP.
	# '|' as the delimiter: the wallpaper is a path, so '/' cannot be one.
	sed -i "/last-image/s|value=\"[^\"]*\"|value=\"$WP\"|" "$CONF/xfce4-desktop.xml"
	grep -q "$WP" "$CONF/xfce4-desktop.xml" ||
		echo "look: could not set the wallpaper to $WP" >&2
else
	cat > "$CONF/xfce4-desktop.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>

<channel name="xfce4-desktop" version="1.0">
  <property name="backdrop" type="empty">
    <property name="screen0" type="empty">
      <property name="monitorVNC-0" type="empty">
        <property name="workspace0" type="empty">
          <property name="color-style" type="int" value="0"/>
          <property name="image-style" type="int" value="5"/>
          <property name="last-image" type="string" value="$WP"/>
        </property>
      </property>
    </property>
  </property>
</channel>
EOF
fi

# GTK 3 prefers XSETTINGS, but a gtk-3.0/settings.ini wins for apps that read it
# first; keep both in step so nothing opens light-on-light.
mkdir -p "$HOME/.config/gtk-3.0" "$HOME/.config/gtk-4.0"
for d in gtk-3.0 gtk-4.0; do
	cat > "$HOME/.config/$d/settings.ini" <<EOF
[Settings]
gtk-theme-name=Arc
gtk-icon-theme-name=Papirus
gtk-application-prefer-dark-theme=0
gtk-font-name=Carlito 10
EOF
done

# The wallpapers are dark photographs and the theme is light, so the desktop's
# icon labels are white with a shadow instead of the theme's dark text: a label
# sits on a picture, not on a theme surface.
cat > "$HOME/.config/gtk-3.0/gtk.css" <<'EOF'
XfdesktopIconView.view { color: #ffffff; text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95); }
XfdesktopIconView.view:selected { color: #ffffff; }
EOF

# The launchers: one desktop file per app, from the image, so an image change
# reaches the desktops that already exist.
for f in /usr/local/share/class/desktop/*.desktop; do
	[ -e "$f" ] || continue
	name=$(basename "$f")
	# A launcher whose program is not in this image is left out instead of
	# dangling (a launcher in the list may not exist in every image).
	cmd=$(sed -n 's/^Exec=//p' "$f" | awk '{print $1}')
	[ -n "$cmd" ] && command -v "$cmd" >/dev/null 2>&1 || continue
	# The browser tile belongs to the admin desktop only: student sessions have
	# the browser (JupyterLite runs in it) but no shortcut to it on the desktop.
	if [ "$name" = "browser.desktop" ] && [ "${ADMIN_SESSION:-0}" != "1" ]; then
		continue
	fi
	cp -f "$f" "$HOME/Desktop/"
	chmod 755 "$HOME/Desktop/$name"
done

# A home that already got the browser tile before this rule: take it back out
# of the student sessions (their desktops are bind mounts and keep old files).
if [ "${ADMIN_SESSION:-0}" != "1" ]; then
	rm -f "$HOME/Desktop/browser.desktop"
fi

# Thunar and GIO keep their own "trusted launcher" flag; missing gio is fine.
if command -v gio >/dev/null 2>&1; then
	for f in "$HOME"/Desktop/*.desktop; do
		[ -e "$f" ] && gio set "$f" metadata::trusted true 2>/dev/null || true
	done
fi
