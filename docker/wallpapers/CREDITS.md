# Wallpapers

Galaxies only — a classroom's desktop icons have to win against the picture, and
a busy star field loses that fight whatever the theme does. Four NASA images,
public domain (NASA media are generally not copyrighted; see
<https://www.nasa.gov/nasa-brand-center/images-and-media/>), downloaded once and
vendored here so an image build never depends on NASA being up.

Each was lifted and hazed for the light theme:
`-modulate 130,50 -level 0%,55% -fill white -colorize 38 -blur 0x2` — brighter
(mean luminance 116–170), desaturated and softly blurred, so the dark icon
labels read on every one while the shape of the galaxy still shows.

| File | NASA ID | Object |
|---|---|---|
| `galaxy-1.jpg` | `PIA04921` | Andromeda galaxy |
| `galaxy-2.jpg` | `PIA15426` | The Sombrero Galaxy |
| `galaxy-3.jpg` | `PIA10200` | The Whirlpool Galaxy (M51) |
| `galaxy-4.jpg` | `PIA15630` | The Pinwheel Galaxy (M101) |

A session picks one with `WALLPAPER=/usr/share/backgrounds/class/galaxy-N.jpg`
(`docker-compose.yml` sets a different one per session).
