# Kiek tai kainuoja?!

Public-party price-guessing quiz. Projector screen: `screen.html?room=CODE`; players scan the QR from the lobby or open `play.html?room=CODE` and enter only a name; the organiser runs the show from `host.html`.

- 100 real Lithuanian retail listings (pigu.lt and senukai.lt), five stages of 20, 20 seconds per item.
- Closest guess 3 points, second 2, third 1.
- Prices checked 2026-12-30 public regular prices; price screenshots are stored under `assets/proofs/`.
- Static site; live state uses a public MQTT-over-WebSocket broker, so keep the organiser tab open during the game.
