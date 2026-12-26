# SF Street Parking — Live Curb-Side Map

A modern, Google Maps-inspired San Francisco street-parking & street-sweeping web app powered by live DataSF (SFMTA) APIs and MapLibre GL JS. Built for GitHub Pages with zero backend or API keys required.

## Features
- **Left & Right Curb-Side Rendering:** Every street block is offset to its Left (`L`) and Right (`R`) curb sides so both sides of the street are clearly visible and independently tappable.
- **Live Time Scrubbing:** Defaults to current San Francisco time (`America/Los_Angeles`), with a date picker and smooth 24-hour slider (15-min steps) to watch street curbs change color instantly.
- **Real SF Rules Engine:**
  - **Green:** OK to park (no active sweeping or prohibition; or user holds matching RPP permit).
  - **Amber:** Caution — street sweeping starts within 60 minutes, or active time-limited / RPP zone.
  - **Red:** No Parking — active street sweeping, no parking anytime, no stopping, no overnight parking, or government permit zone.
  - Handles 1st–5th week-of-month sweeping schedules, SFMTA major/minor holidays, and overnight windows (e.g., `22:00–06:00`).
- **Live DataSF APIs:**
  - [Street Sweeping Schedule (`yhqp-riqs`)](https://data.sfgov.org/resource/yhqp-riqs.json)
  - [Parking Regulations (`hi6h-neyh`)](https://data.sfgov.org/resource/hi6h-neyh.json)
- **Mobile & Desktop Ready:** Floating search bar (Nominatim bounded to SF), quick neighborhood chips, GPS "My Location" button, RPP permit filter, and slide-up detail sheet.

## Run Tests
```bash
node --test tests/rules.test.mjs
```
