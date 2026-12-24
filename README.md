# TV home screen

A small home screen for Samsung TVs, as a [TizenBrew](https://github.com/reisxd/TizenBrew) add-on.
Tiles for the Xbox (HDMI), TizenTube, Stremio and YouTube, with a clock, weather and popular films.

- `app/index.html`: the screen
- `service/service.js`: runs on the TV, only reachable from the TV itself. Opens apps and switches to HDMI.

It contacts geojs.io (rough location), open-meteo.com (weather) and Stremio's public film catalogue.

Optional: connect your Stremio account with a code to see what you were watching. The list is only read,
and the login key stays in the TV's own storage.
