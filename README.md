# Aufwind

A paragliding simulator that runs in the browser, over real terrain. *Aufwind* is German for rising air.

**Play it: <https://tiberiu02.github.io/aufwind/>** (computer or phone, nothing to install)

![Ready for take-off above the Lauterbrunnen valley](docs/launch.jpg)

| | |
| --- | --- |
| ![Winter in front of the Eiger](docs/winter.jpg) | ![October in Zermatt](docs/autumn.jpg) |
| ![Smoke trail over Lake Thun](docs/smoke.jpg) | ![Pilot's view in the Lauterbrunnen valley](docs/cockpit.jpg) |
| ![Gliding over a sea of fog on Lake Lucerne](docs/fog.jpg) | ![The signpost menu](docs/menu.jpg) |

| | |
| --- | --- |
| ![Choosing a launch on the map](docs/map.jpg) | ![On a phone](docs/phone.jpg) |

## Where you can fly

**Switzerland:** Niederhorn (Interlaken), First (Grindelwald), Schiltgrat (Lauterbrunnen), Riffelberg (Zermatt), Fiescheralp (Aletsch), Les Ruinettes (Verbier), Ebenalp (Appenzell), Sonchaux (Lake Geneva), Rigi Kulm (Lake Lucerne)

**Further afield:** Col de la Forclaz (Annecy), Plan de l'Aiguille (Chamonix), Dune du Pilat, Izaña (Tenerife), Babadağ (Ölüdeniz), Sarangkot (Pokhara), Asagiri (Mount Fuji), Pedra Bonita (Rio de Janeiro), Makapu'u (Hawai'i), Lion's Head (Cape Town)

Launches and landing fields are where they are in reality, mostly as mapped in OpenStreetMap.

**Anywhere:** pick a mountainside on the map of the world. The game looks through the elevation data for a slope to run down and a flat field in gliding distance, sets wind and hour to suit, and gives the launch a link you can share. National aerial photos exist for Switzerland, France, Spain, Japan and the United States; elsewhere the ground comes from satellite pictures and looks coarse from close by. The map on board is the national topographic one in those countries; everywhere else the game draws its own, with contour lines and shading.

## What to do there

- **Medals.** Seven challenges at every site: 24 rings laid along the real slopes, a race around two turnpoints against three pilots at bronze, silver and gold pace, spot landing, climb, cross-country, low pass, tricks. Medals buy colours for the wing.
- **Summits.** Fly over a named mountain, close to its top, and it goes into your collection. Every peak on the map counts, at every launch.
- **Logbook.** Every flight with its track, and what they add up to.
- **Cross-country.** The world has no edge. Climb under a cloud, glide to the next one, and see your flight scored as pilots do it: distance over up to three turning points, more for a triangle.
- **Flight of the day.** Everyone gets the same site, weather, glider and task; fly it every day to keep your streak.
- **Ghosts and friends.** On rings and races your best flight flies along. The report turns a finished course into a link: whoever opens it flies against your ghost, in the same weather and with the same wing. The whole flight is in the link; there is no server.
- **Flying together.** Send a link and up to eight friends take off beside you, in the same place, weather and thermals. The browsers connect with each other directly, so there is still no server; [docs/together.md](docs/together.md) says how, and which public services help with the first contact.
- **Seasons and weather.** Snow down to the snow line of the date, golden larches in October, bare trees in winter, a sea of fog with a glory around your shadow, or the weather at the site right now.
- **Replay and photos.** Watch a flight again with film cameras, or stop time, move the camera, the sun and the lens, and save a 4K picture.

## Controls

| | Keyboard | Touch |
| --- | --- | --- |
| Run and launch | hold `Space` | hold the button |
| Turn | `A` `D` or `←` `→`, with `Shift` for a hard turn | pull the left or right side of the screen down |
| Slow down, flare | `S` or `↓` | pull both sides down |
| Speed bar | `W` or `↑` | speed bar button |
| Big ears, to come down faster | `B` | button |
| One brake at a time | `Q` `E` | |
| Weight shift only | | slide a thumb sideways, or tilt the phone (in the settings) |
| Camera, map | `C`, `M` | buttons |
| Photo mode, smoke | `F`, `X` | in the pause menu |
| Call your friends | `J` | hand button |
| Time ×4 | `T` | in the pause menu |
| Look around, zoom | drag, wheel | drag or pinch in the middle |

A gamepad works too: the triggers are the brakes. "First flight lesson" explains the rest in the air, and the lesson next to the climb medal teaches how to find and centre a thermal. Every flight ends with a report: map, altitude profile, personal bests, and the track as an IGC file for real flight-analysis tools.

## What is simulated

- **The glider.** Lift, drag and moment are computed for 14 strips along the canopy, 200 times per second. Each strip has its own airspeed, angle of attack and internal pressure, so stalls, spins, spirals, asymmetric collapses and surges come out of the physics and are not scripted. Five wings are matched to typical data-sheet numbers, from a school glider to a mini wing; [docs/physics.md](docs/physics.md) compares the result with published figures. "Real air" off softens the turbulence, keeps the wing open and helps you stay in the core of a thermal.
- **The air.** The wind is solved over the actual terrain with a potential-flow model, so there is lift in front of ridges, sink and rotor behind them, and stronger wind over crests. On top come valley and slope winds that follow the sun, and thermals that start where sunny, dry, steep ground really is, lean with the wind and build the clouds you see. The other pilots and the birds use the same air: where they climb, you can climb.
- **The place.** Elevation, houses, forests, roads, railways, waterfalls and cableways are streamed while you fly, with more detail the closer you get, and cars, trains, boats and gondolas move on them. Pilots wait beside their wings at launch, and the people at the landing field cheer when you hit the target. In Switzerland every tree stands where the national laser scan found one, at its measured height, as a conifer or a broadleaf according to the forest inventory. Elsewhere trees are found in the aerial photo. The ground is built from real surfaces (turf, forest floor, stones, layered rock, snow, sand) lit by the sun; the aerial photo only gives them their colour and shows through in the distance.
- **The light.** Sky, haze and sunlight come from an atmosphere model for the date, time and position of the sun. Clouds are volumes that throw shadows.
- **The speed.** The game learns the refresh rate of the screen and adjusts its resolution to keep up with it. The settings can cap it at 60 pictures a second to save power, and show the frame rate.

It is a game. It cannot teach you to fly: for that, find a certified school.

## Running it yourself

```sh
npm install
npm run dev     # http://127.0.0.1:5173
npm test        # flight model, wind solver and game rules
npm run build   # static files in dist/
```

Built with TypeScript, [three.js](https://threejs.org) and Vite. All models and sounds are generated in code; the repository holds no assets apart from the icons and screenshots. Every push to `main` is tested and published to GitHub Pages.

| Folder | What is in it |
| --- | --- |
| `src/sim` | Glider aerodynamics, wind solver, thermals and turbulence |
| `src/world` | Terrain streaming, map geometry, atmosphere, vegetation, buildings |
| `src/render` | Sky, clouds, canopy, pilot and other models |
| `src/game` | Sites, flight session, cameras, input, other pilots |
| `src/ui` | Menu, instruments, map, panels |

## Data and licences

The code is under the [MIT licence](LICENSE). The map data belongs to others and is loaded from their public services while you play:

| Data | Source |
| --- | --- |
| Aerial photos and national map, Switzerland | © [swisstopo](https://www.swisstopo.admin.ch) |
| Aerial photos and map, France | © [IGN](https://geoservices.ign.fr/bdortho), BD ORTHO |
| Aerial photos and map, Spain | [PNOA](https://pnoa.ign.es) © Instituto Geográfico Nacional, CC BY 4.0 |
| Aerial photos and map, Japan | [GSI](https://maps.gsi.go.jp/development/ichiran.html) tiles |
| Aerial photos and map, United States | [USGS](https://basemap.nationalmap.gov) The National Map |
| Satellite images elsewhere | [Sentinel-2 cloudless 2020](https://s2maps.eu) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0 |
| Trees in Switzerland: laser-measured heights and forest mix | © BAFU, [Swiss National Forest Inventory](https://opendata.swiss/en/dataset/vegetationshohenmodell-lidar-lfi1) |
| Elevation | © [Mapterhorn](https://mapterhorn.com/attribution) and its sources |
| Buildings, forests, roads, railways, streams, cableways, names | © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, served by [OpenFreeMap](https://openfreemap.org) |

**The satellite images may only be used non-commercially.** They cover Ölüdeniz, Pokhara, Rio de Janeiro, Cape Town and most launches of your own outside the five countries above. For commercial use, replace that source in `src/world/sources.ts`.

The "Right now" button and the place search ask [Open-Meteo](https://open-meteo.com) (weather data CC BY 4.0, free for non-commercial use). Only the coordinates of the site or the words you search for are sent.

Typefaces: Istok Web and B612, both under the SIL Open Font License.
