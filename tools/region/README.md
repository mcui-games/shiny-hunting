# Shinies region map

`build.py` draws the river valley on the Shinies tab from the tileset in `pack/` and writes:

- `public/region/ground.webp`: the ground, with 4 frames of moving water and lava
- `public/region/ground-still.webp`: the first frame, for reduced motion
- `public/region/obj/*.png`: trees, rocks, tall grass and the house, drawn over the ground so shinies can walk behind them
- `src/lib/region.json`: where each object stands, and where each kind of shiny lives and may wander

Rebuild after changing the map: `python3 tools/region/build.py` (needs Pillow and NumPy). The map is seeded, so the same code always gives the same map.

## Credits

Tiles and objects: [Monster Taming Game Essentials](https://scarloxy.itch.io/mpwsp01) by Scarloxy, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: arranged into a map, shrunk to half size, the ash, basalt and lava recoloured from the pack's sand, grass and water, and the water animation added.
