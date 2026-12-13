# Wallpapers

Space imagery from NASA's Image and Video Library — public domain (NASA
media are generally not copyrighted; see
<https://www.nasa.gov/nasa-brand-center/images-and-media/>). Downloaded once
and vendored here so an image build never depends on NASA being up.

| File | NASA ID | Description |
|---|---|---|
| `space-1.jpg` | `GSFC_20171208_Archive_e000842` | Pillars of Creation (Hubble) |
| `space-2.jpg` | `carina_nebula` | Carina Nebula, James Webb Space Telescope NIRCam |
| `space-3.jpg` | `PIA04921` | Andromeda galaxy (Spitzer) |
| `space-4.jpg` | `PIA22766` | Cassini orbiting Saturn |
| `space-5.jpg` | `PIA15426` | The Sombrero Galaxy |
| `space-6.jpg` | `PIA03606` | Crab Nebula |

A session picks one with `WALLPAPER=/usr/share/backgrounds/class/space-N.jpg`
(docker-compose.yml sets a different one per session).
