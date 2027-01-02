"""Builds the Shinies region map from the Scarloxy tileset (tools/region/pack, CC BY 4.0).

    python3 tools/region/build.py

Writes public/region/ground.webp (animated water and lava), public/region/ground-still.webp,
public/region/obj/*.png and src/lib/region.json (objects, and where each kind of shiny lives).
Biomes are shaped by seeded noise on a vertex grid and drawn with dual-grid autotiling: each
tile looks at its four corners and picks an edge, corner or inner-corner piece, so every edge
is irregular. The same seed always gives the same map."""
import json, os, random
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
ROOT = os.path.join(HERE, 'pack')
SEED = 11
T = 64
COLS, ROWS = 48, 30
VW, VH = COLS + 1, ROWS + 1
rng = random.Random(SEED)
nrng = np.random.default_rng(SEED)

world = np.array(Image.open(f'{ROOT}/tilesets/world.png').convert('RGBA')).astype(np.float32)
coast = np.array(Image.open(f'{ROOT}/tilesets/coast.png').convert('RGBA')).astype(np.float32)
obj_cache = {}
def obj(n):
    if n not in obj_cache:
        obj_cache[n] = Image.open(f'{ROOT}/objects/{n}.png').convert('RGBA')
    return obj_cache[n]

# ---------- recolouring by pixel class (grass / sand-or-rock / water) ----------
def classes(a):
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    water = b > r + 20
    grass = (g > r) & ~water
    return grass, ~grass & ~water, water

def tint(a, mask, lo, hi):
    lum = (0.3 * a[..., 0] + 0.55 * a[..., 1] + 0.15 * a[..., 2]) / 255.0
    lum = np.clip((lum - 0.35) / 0.6, 0, 1)[..., None]
    col = np.array(lo, np.float32) * (1 - lum) + np.array(hi, np.float32) * lum
    a[..., :3] = np.where(mask[..., None], col, a[..., :3])

ASH = ((92, 84, 84), (124, 114, 110))
BASALT = ((46, 38, 42), (64, 54, 56))
LAVA = ((200, 60, 20), (255, 190, 70))

def recolour(src, grass_to=None, sand_to=None, water_to=None):
    a = src.copy(); g, s, w = classes(a)
    if grass_to: tint(a, g, *grass_to)
    if sand_to: tint(a, s, *sand_to)
    if water_to: tint(a, w, *water_to)
    return a

# The pack's water frames are all identical, so the animation is made here: the open-water
# pixels (the colours of the plain water tile) drift 16 px a frame, which loops after 4 frames;
# shoreline foam stays put.
def drift(src, frame):
    a = src.copy()
    fill = src[T:2 * T, T:2 * T]
    colours = {tuple(px) for px in fill.reshape(-1, 4).astype(int)}
    flat = a.reshape(-1, 4).astype(int)
    key = flat[:, 0] * 65536 + flat[:, 1] * 256 + flat[:, 2]
    fkey = {c[0] * 65536 + c[1] * 256 + c[2] for c in colours}
    is_water = np.isin(key, list(fkey)).reshape(a.shape[:2])
    ys, xs = np.mgrid[0:a.shape[0], 0:a.shape[1]]
    shifted = fill[(ys + 16 * frame) % T, (xs + 16 * frame) % T]
    a[is_water] = shifted[is_water]
    return a

world_ash = recolour(world, sand_to=ASH)              # ash on grass
RIM = ((34, 26, 28), (96, 70, 60))
SHEETS = []
for f in range(4):
    c = drift(coast, f)
    SHEETS.append({
        'coast': c, 'world': world, 'world_ash': world_ash,
        'coast_dark': recolour(coast, sand_to=ASH, water_to=BASALT),          # basalt (still) on ash
        'coast_lava': recolour(c, grass_to=BASALT, water_to=LAVA, sand_to=RIM),  # flowing lava, rocky rim
    })

def tile(sheet, c, r):
    return Image.fromarray(sheet[r * T:(r + 1) * T, c * T:(c + 1) * T].astype(np.uint8), 'RGBA')

# layer: (sheet, patch block, inverse block)
LAYERS = {
    'sand':  ('coast', (6, 0), (9, 0)),
    'grass': ('world', (0, 6), (0, 0)),
    'snow':  ('world', (0, 12), (0, 18)),
    'ice':   ('world', (3, 18), (6, 18)),
    'lake':  ('coast', (0, 0), (3, 0)),
    'ash':   ('world_ash', (0, 0), (0, 6)),
    'dark':  ('coast_dark', (9, 0), (6, 0)),
    'lava':  ('coast_lava', (0, 0), (3, 0)),
}
CASE = {15: ('P', 1, 1), 1: ('P', 0, 0), 2: ('P', 2, 0), 4: ('P', 0, 2), 8: ('P', 2, 2),
        3: ('P', 1, 0), 12: ('P', 1, 2), 5: ('P', 0, 1), 10: ('P', 2, 1),
        14: ('I', 0, 0), 13: ('I', 2, 0), 11: ('I', 0, 2), 7: ('I', 2, 2)}
tile_cache = {}
def layer_tile(name, case, frame=0):
    key = (name, case, frame)
    if key not in tile_cache:
        sheet, (px, py), (ix, iy) = LAYERS[name]
        k, dx, dy = CASE[case]
        bx, by = (px, py) if k == 'P' else (ix, iy)
        tile_cache[key] = tile(SHEETS[frame][sheet], bx + dx, by + dy)
    return tile_cache[key]

# ---------- masks on the vertex grid ----------
def noise(scale, octaves=3):
    out = np.zeros((VH, VW))
    amp = 1.0
    for o in range(octaves):
        s = max(2, int(scale * 2 ** o))
        g = nrng.random((VH // s + 3, VW // s + 3))
        ys, xs = np.mgrid[0:VH, 0:VW] / s
        y0, x0 = ys.astype(int), xs.astype(int)
        fy, fx = ys - y0, xs - x0
        fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
        v = (g[y0, x0] * (1 - fx) + g[y0, x0 + 1] * fx) * (1 - fy) + (g[y0 + 1, x0] * (1 - fx) + g[y0 + 1, x0 + 1] * fx) * fy
        out += (v - 0.5) * amp; amp *= 0.5
    return out

YS, XS = np.mgrid[0:VH, 0:VW].astype(float)
def blob(cx, cy, rx, ry, warp=0.5, scale=6):
    d = ((XS - cx) / rx) ** 2 + ((YS - cy) / ry) ** 2
    return d + noise(scale, 2) * warp * 2 < 1

def stroke(points, width, warp=0.3):
    m = np.zeros((VH, VW), bool)
    pts = []
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        n = int(max(abs(x1 - x0), abs(y1 - y0)) * 3) + 1
        pts += [(x0 + (x1 - x0) * t / n, y0 + (y1 - y0) * t / n) for t in range(n)]
    nz = noise(5)
    for x, y in pts:
        m |= (XS - x) ** 2 + (YS - y) ** 2 < width ** 2
    return m & (nz * warp * 4 + 1 > 0.3) | ((XS - 0) < -1)

def dilate(m, n=1):
    for _ in range(n):
        p = np.pad(m, 1)
        m = np.zeros_like(m)
        for dy in range(3):
            for dx in range(3):
                m |= p[dy:dy + VH, dx:dx + VW]
    return m

def erode(m, n=1):
    return ~dilate(~m, n)

def clean(m):
    for _ in range(12):
        tl, tr, bl, br = m[:-1, :-1], m[:-1, 1:], m[1:, :-1], m[1:, 1:]
        d1 = tl & br & ~tr & ~bl
        d2 = tr & bl & ~tl & ~br
        if not (d1.any() or d2.any()):
            break
        m = m.copy()
        m[:-1, 1:] |= d1; m[1:, :-1] |= d1
        m[:-1, :-1] |= d2; m[1:, 1:] |= d2
    return m

def opening(m):  # drop single-vertex specks and pinholes
    return dilate(erode(m)) | (m & erode(dilate(m)) & dilate(erode(m), 1))

# ---------- render ----------
def render(order, masks, frame):
    canvas = Image.new('RGBA', (COLS * T, ROWS * T))
    base = tile(SHEETS[frame]['coast'], 1, 1)
    for r in range(ROWS):
        for c in range(COLS):
            canvas.alpha_composite(base, (c * T, r * T))
    for name in order:
        m = masks[name]
        tl, tr, bl, br = m[:-1, :-1], m[:-1, 1:], m[1:, :-1], m[1:, 1:]
        case = tl * 8 + tr * 4 + bl * 2 + br
        for r in range(ROWS):
            for c in range(COLS):
                k = int(case[r, c])
                if k and k in CASE:
                    canvas.alpha_composite(layer_tile(name, k, frame), (c * T, r * T))
    return canvas

def nest(child, parent, gap=1):
    return clean(child & erode(parent, gap))

def apart(a, b):  # keep sibling layers from sharing a tile
    return a & ~dilate(b, 1)

# ---------- the valley ----------
def design_valley():
    land = ~blob(-2, 31, 14, 9, 0.5, 5)
    river = stroke([(49, 9), (42, 11), (35, 10), (28, 14), (22, 13), (15, 18), (9, 24), (4, 28)], 1.5)
    sand = clean(opening(land & ~river))
    desert_hole = blob(34, 25, 10, 5, 0.55, 5)
    grass = nest(land & ~desert_hole & ~dilate(river, 1), sand, 1)
    snow = nest(blob(38, 2, 13, 6, 0.6, 5) & (YS < 9.5), grass, 1)
    ice = nest(blob(41, 2.5, 3.6, 2, 0.3), snow, 1)
    lake = nest(blob(23, 21, 3.6, 2.6, 0.5, 3), grass, 2)
    ash = nest(apart(blob(8, 6, 8, 6, 0.5, 4), lake), grass, 2)
    dark = nest(blob(8, 5.6, 5, 3.8, 0.45, 3), ash, 1)
    lava = nest(blob(8, 5.2, 2.8, 2.1, 0.25), dark, 1)
    forest = (blob(22, 5, 7, 3.5, 0.6, 4) | blob(44, 17, 5, 4, 0.5, 4)) & grass
    grove = blob(27, 7.5, 3.2, 2.2, 0.4) & grass
    return dict(masks=dict(sand=sand, grass=grass, snow=snow, ice=ice, lake=lake, ash=ash, dark=dark, lava=lava),
                order=['sand', 'grass', 'snow', 'ice', 'lake', 'ash', 'dark', 'lava'],
                forest=forest & ~grove, grove=grove, center=(17, 11),
                desert=sand & ~grass & blob(34, 25, 11, 6, 0.3), meadow=grass & ~forest & ~grove & ~dilate(lake | snow | ash, 1),
                rocky=grass & ~forest & dilate(ash, 4) & ~dilate(ash, 1) & ~dilate(lake, 1) & (blob(38, 11.5, 6, 2, 0.3) | True))

D = design_valley()

# ---------- objects ----------
things = []  # (name, centre x, bottom y) in full-size pixels
def place(name, cx, by):
    things.append((name, cx, by))

def at(mask, x, y):  # pixel → nearest vertex
    c, r = int(round(x / T)), int(round(y / T))
    return 0 <= r < VH and 0 <= c < VW and mask[r, c]

def poisson(mask, radius, tries=4000, margin=0):
    pts = []
    for _ in range(tries):
        x, y = rng.uniform(0, COLS * T), rng.uniform(0, ROWS * T)
        if at(mask, x, y) and all((x - a) ** 2 + (y - b) ** 2 > radius ** 2 for a, b in pts):
            pts.append((x, y))
    return pts

blocked = np.zeros((VH, VW), bool)
cx, cy = D['center']
place('house_small', cx * T, cy * T + 60)  # Michael's house
blocked |= blob(cx, cy - 1.5, 3.6, 3, 0)

for x, y in poisson(D['forest'] & erode(D['forest']) | D['forest'] & (noise(3) > 0.05), 62):
    place(rng.choice(['green_tree', 'green_tree', 'green_tree_bushy', 'green_tree_small']), x, y + 40)
for x, y in poisson(D['grove'], 66):
    place(rng.choice(['teal_tree', 'teal_tree_bushy', 'teal_tree_small']), x, y + 40)
# a few loose trees so the forest fades out instead of stopping
edge = dilate(D['forest'], 3) & ~dilate(D['forest'], 1) & D['meadow']
for x, y in poisson(edge, 260, 800)[:9]:
    place(rng.choice(['green_tree_small', 'green_tree_bushy', 'green_tree']), x, y + 40)
snow = D['masks']['snow']
for x, y in poisson(snow & ~dilate(D['masks']['ice'], 1) & erode(snow), 210, 1500)[:10]:
    place(rng.choice(['ice_tree', 'ice_tree', 'icerock1', 'icerock2']), x, y + 40)
desert = D['desert'] & erode(D['desert'])
for x, y in poisson(desert, 250, 1500)[:9]:
    place(rng.choice(['palm', 'palm_alt', 'palm_small', 'sandrock1', 'sandrock2']), x, y + 40)
for x, y in poisson(D['rocky'], 190, 1200)[:7]:
    place(rng.choice(['grassrock1', 'grassrock2']), x, y + 30)
ashm = D['masks']['ash'] & ~dilate(D['masks']['dark'], 1)
obj_cache['basaltrock'] = Image.fromarray(recolour(np.array(obj('sandrock1')).astype(np.float32), sand_to=BASALT).astype(np.uint8))
for x, y in poisson(ashm, 180, 1000)[:6]:
    place('basaltrock', x, y + 30)
tall = D['meadow'] & (noise(2.5) > 0.12) & ~blocked
for x, y in poisson(tall, 58, 3000)[:36]:
    place('grass', x, y + 36)


# ---------- output (everything at half size: 32 px tiles, 2 px per art pixel) ----------
out = os.path.join(REPO, 'public', 'region')
os.makedirs(os.path.join(out, 'obj'), exist_ok=True)
half = lambda im: im.resize((im.width // 2, im.height // 2), Image.NEAREST)
frames = [half(render(D['order'], D['masks'], f)) for f in range(4)]
frames[0].save(os.path.join(out, 'ground-still.webp'), lossless=True, quality=100, method=6)
frames[0].save(os.path.join(out, 'ground.webp'), save_all=True, append_images=frames[1:], duration=320, loop=0, lossless=True, quality=100, method=6)
names = sorted({n for n, _, _ in things})
for n in names:
    half(obj(n)).save(os.path.join(out, 'obj', f'{n}.png'), optimize=True)

sea = ~D['masks']['sand']
lake = D['masks']['lake']
swim = (lake & erode(lake)) | (erode(sea, 1) & dilate(~sea, 3))
snow = D['masks']['snow']
land = D['masks']['sand'] & ~lake
homes = {
    'water': swim, 'ghost': dilate(D['grove'], 2) & land & ~dilate(lake | sea, 1) & ~blocked, 'ice': snow & ~D['masks']['ice'],
    'fire': D['masks']['ash'] & ~D['masks']['dark'], 'rock': D['rocky'], 'desert': desert,
    'forest': dilate(D['forest'], 1) & ~erode(D['forest'], 1) & D['masks']['grass'], 'grass': D['meadow'] & ~blocked,
    'sky': land & erode(land, 1),
}
walk = {k: ((lake | sea) if k == 'water' else land) & ~blocked for k in homes}
walk['water'] = erode(lake | sea, 1)
walk['sky'] = np.ones_like(land)
edge = (XS > 1) & (XS < VW - 2) & (YS > 2) & (YS < VH - 2)
rows = lambda m: [''.join('1' if v else '0' for v in row) for row in (m & edge)]
objects = []
for n, x, y in sorted(things, key=lambda t: t[2]):
    im = obj(n)
    objects.append([n, round(x / 2), round(y / 2), im.width // 2, im.height // 2])
region = {
    'w': COLS * T // 2, 'h': ROWS * T // 2, 'cell': T // 2,
    'start': [round(cx * T / 2), round(cy * T / 2)],
    'house': [round(cx * T / 2), round(cy * T / 2 + 30)],
    'objects': objects,
    'homes': {k: rows(v) for k, v in homes.items()},
    'roam': {k: rows(dilate(homes[k], 2) & walk[k]) for k in homes},
}
with open(os.path.join(REPO, 'src', 'lib', 'region.json'), 'w') as f:
    json.dump(region, f, separators=(',', ':'))
print('ground', os.path.getsize(os.path.join(out, 'ground.webp')), 'objects', len(objects), 'kinds', {k: int(v.sum()) for k, v in homes.items()})
