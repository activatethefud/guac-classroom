# Wallpapers

Four NASA photographs — **no star fields**: dense stars compete with the desktop
icons, and the icon labels (dark, because the theme is light) need a picture
that is mostly one bright subject. Each is processed for exactly that:

```
-resize 2560x2560> -modulate 108–125,72–85 -level 0%,52–75%
-fill white -colorize 12–34% -blur 0x1–1.2 -quality 88
```

i.e. downscaled from NASA's original, lifted (mean luminance 171–198),
mildly desaturated, slightly hazed and very softly blurred, and then a **white
gradient over the left third** — the column the desktop's icons and labels sit
in — so legibility does not depend on what the photograph happens to show
there. The subject still shows on the right.

NASA media are generally not copyrighted (public domain; see
<https://www.nasa.gov/nasa-brand-center/images-and-media/>). The originals are
downloaded once and vendored here, so an image build never depends on NASA
being up.

| File | NASA ID | Photograph | Processing |
|---|---|---|---|
| `mars.jpg` | `PIA19912` | Mars, Mount Sharp from Curiosity | gentle lift (mean 198) |
| `jupiter.jpg` | `PIA26077` | Jupiter's belts and zones, Juno | mean 192 |
| `sun.jpg` | `PIA26681` | The Sun, Solar Dynamics Observatory | mean 179 |
| `moon.jpg` | `as11-40-5902` | Apollo 11, Aldrin on the lunar surface | mean 171 |

A session picks one with `WALLPAPER=/usr/share/backgrounds/class/<name>.jpg`
(`docker-compose.yml` sets Mars, Jupiter and the Sun for the three sessions;
the Moon is the spare).
