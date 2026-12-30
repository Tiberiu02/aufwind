# How the flying works, and how close it is

Nothing about a flight is scripted. The canopy is cut into 14 strips along its arc. Every strip sees its own airflow (speed of the whole system, its rotation, and the wind at that spot), has its own brake, its own stall and its own folding, and produces its own lift and drag. The pilot hangs 7.5 m below. Everything else comes out of adding up those forces 200 times a second: pendulum swings, sink in a turn, spiral dives, surges, spins, collapses.

The coefficients are not guessed. When a wing is created, its rigging angle and drag are solved so that it meets its data sheet at trim and at full speed. The rest is checked against published figures by [`tests/reference.test.ts`](../tests/reference.test.ts).

## The EN B wing next to published figures

| | Game | Published | Source |
|---|---|---|---|
| Trim speed, glide | 39.5 km/h, 10.1 | 38–40 km/h, 10.5 | [1] |
| Top speed | 54 km/h | 53–55 km/h | [1] |
| Slowest speed on the brakes | 26 km/h | 23–25 km/h | [1], [2] |
| Lowest sink | 1.07 m/s | 1.05 m/s | [1] |
| Stall | at 90 % of the brake travel | at the end of the travel | [2] |
| Pitch swing after a pull on the brakes | about 6 s, gone after two or three swings | about 5 s | [3] |
| Spiral dive | 15–19 m/s, 3.6 g | 10–22 m/s, 3–4.5 g | [4], [5] |
| Front collapse | opens in 2.3 s, 11° dive | opens in under 3 s, dive under 30° | [2] |
| Half the wing folded | turns 80–180°, loses 20–30 m | turns 90–180°, loses 30–40 m | [6] |
| Big ears | 2.1 m/s, 2.9 with speed bar | no figure used | |
| Steep turn to steep turn, 45° to 45° | 1.8–2.0 s | no figure used | |
| One brake buried | spins on the spot, up to about 70°/s, flies on when it is let go | no figure used | |

Flying into rising air the wing falls 3–5° behind the pilot, and where the lift ends it dives by 4–9° before it swings level: that is what every pilot is taught to expect and to catch with the brakes. Full brakes from trim at about a metre above the ground trade the speed for a moment of level flight; pulled higher up, the wing stalls and drops.

Sink in a turn follows the load on the wing (the power 1.5 of the load) plus 5 to 30 % for the pulled brake.

## The air

- **Wind over terrain:** a linear flow solution over the real elevation data, on a 100 m grid for 25 km around and a 25 m grid near the pilot. It gives ridge lift, lee sink and the speed-up over crests. Behind obstacles there is shelter and rotor. Near the ground the wind follows the logarithmic profile.
- **Thermals** start where the sun heats the ground most: slope, aspect, ground colour and terrain shape decide. They have a life cycle, lean with the wind, are strongest in the lower middle and end at cloud base. They have an even core, an edge that is crossed in a few seconds and bulges in and out, a ring of sinking air around them, and weak bubbles in the sinking air in between.
- **Valley wind and slope wind** follow the sun's daily rhythm.
- **Air density** falls with altitude and warmth, so wings fly faster and sink faster high up on a warm day.
- **Turbulence** has eddies of 38 and 11 m that drift with the wind and reach the wing strip by strip, stronger near rough ground, in the lee and at the edge of thermals.

## What is simplified

The canopy is a rigid arc apart from its folding strips; lines are always tight; a pulled-in or folded part keeps a fixed share of its lift and drag. How a half-folded wing banks (the load moves to the open side), how quickly a surging canopy is slowed and how far a fresh gust holds the wing back are set to match certification tests and what pilots report, not derived. Cravats, line overs and B-stalls do not exist. Relaxed flying, the default, keeps the wing open, softens the turbulence, pulls a little brake at the end of the take-off run where no wind helps, and feeds in the brakes for the landing when both hands go down.

It is a game. It cannot teach you to fly: for that, find a certified school.

## Sources

1. [DHV data sheet GS-01-2647-21](https://service.dhv.de/dbfiles/tmo/stuecklisten/S_GS-01-2647-21.pdf)
2. EN 926-2 limits as quoted in a [DHV test report](https://service.dhv.de/db1/technictestreport2.php?item=-3538) and a [Nova test report](https://www.nova.eu/fileadmin/user_upload/glider/Certification/7261-14-15_Prion_19_en.pdf)
3. A. Nagy, J. Rohacs, [Measuring and modelling the longitudinal motion of paragliders](https://www.icas.org/icas_archive/ICAS2012/ABSTRACTS/831.HTM), ICAS 2012
4. [DHV safety class, item 2683](https://service.dhv.de/db3/muster/safetyclass/id/-2683?lang=en)
5. [DHV safety class, item 2455](https://www.dhv.de/db3/muster/safetyclass/id/-2455?lang=en)
6. [DHV safety class, item 2103](https://service.dhv.de/db3/muster/safetyclass/id/-2103?lang=en)
