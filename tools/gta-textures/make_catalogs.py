"""Builds Vertex Forge's external library catalogs from vf-gtatex scans of a GTA V install:

    data/gta_texture_catalog.json   (kind "textures")  from  vf-gtatex index --out work/textures_raw.json
    data/gta_prop_catalog.json      (kind "props")     from  vf-gtatex props --out work/props_raw.json

Names and metadata only, never pixels. Categories come from name / path keyword rules (first match wins).
If a catalog would be over ~50 MB it is split into data/<catalog>/<category>.json plus an index.json.

    python tools/gta-textures/make_catalogs.py [--work tools/gta-textures/work] [--out data]
"""
import argparse, datetime, json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SPLIT_BYTES = 50 * 1024 * 1024

def words(name):
    """lower-case name split on separators and digits: 'prop_chair_01a' -> {'prop', 'chair', 'a'}"""
    return set(w for w in re.split(r"[^a-z]+", name.lower()) if w)

def has(name, keys):
    """keyword match: whole word, or a word starting with the key (keys of 4+ letters)"""
    ws = words(name); n = name.lower()
    for k in keys:
        if k.startswith("~"):                                   # substring anywhere
            if k[1:] in n: return True
        elif k in ws:
            return True
        elif len(k) >= 5 and any(k in w for w in ws):                    # long keys: inside a word (canyonrock, floortiles)
            return True
        elif len(k) == 4 and any(w.startswith(k) or w.endswith(k) for w in ws):
            return True
    return False

COLOURS = ["red", "blue", "green", "white", "black", "grey", "gray", "yellow", "brown", "beige", "orange", "pink",
           "purple", "cream", "tan", "dark", "light"]

# ======================= textures =======================
TEX_RULES = [   # (category, name keywords)
    ("Doors", ["door", "doors", "dor", "~_dr_", "garagedoor", "shutter"]),
    ("Grime/Dirt overlays", ["grime", "~dirt_ov", "~decal_dirt", "stain", "streak", "leak", "~drip", "damage", "crack",
                             "burn", "scorch", "smudge", "~overlay", "blood", "puddle", "wet"]),
    ("Signs/Decals", ["sign", "decal", "logo", "poster", "graffiti", "graf", "billboard", "advert", "ad", "label", "text",
                      "letter", "number", "arrow", "marking", "sticker", "flyer", "banner", "menu", "plaque", "neon"]),
    ("Brick", ["brick", "bricks", "brk"]),
    ("Roof", ["roof", "shingle", "rooftop", "roofing"]),
    ("Asphalt/Road", ["asphalt", "road", "tarmac", "kerb", "curb", "lane", "highway", "junction", "freeway", "tar"]),
    ("Pavement", ["pavement", "sidewalk", "paving", "pave", "paver", "flagstone", "cobble", "walkway"]),
    ("Concrete", ["concrete", "conc", "cement", "cinder", "breeze", "cnc"]),
    ("Tile", ["tile", "tiles", "tiled", "mosaic", "ceramic"]),
    ("Wood", ["wood", "wooden", "plank", "planks", "timber", "oak", "pine", "ply", "plywood", "parquet", "mahogany",
              "walnut", "veneer", "floorboard"]),
    ("Glass", ["glass", "window", "windows", "mirror", "pane"]),
    ("Metal", ["metal", "railing", "rail", "whiterail", "gutter", "guttering", "drain", "drains", "stormdrain", "steel", "iron", "alum", "aluminium", "chrome", "rust", "rusty", "corrug", "corrugated", "grate",
               "grating", "chainlink", "brass", "copper", "tin", "galv", "mesh", "diamondplate", "tread"]),
    ("Fabric/Carpet", ["carpet", "fabric", "cloth", "rug", "curtain", "leather", "cushion", "textile", "velvet",
                       "canvas", "upholstery", "sofa", "towel", "denim", "wool"]),
    ("Stone/Rock", ["stone", "rock", "rocks", "scree", "shale", "ridge", "erodedrock", "cliffs", "marble", "granite", "slate", "cliff", "boulder", "pebble", "gravel",
                    "sandstone", "limestone", "quarry"]),
    ("Water", ["water", "ocean", "sea", "river", "pool", "wave", "waves", "foam", "lake", "caustic"]),
    ("Grass/Foliage", ["grass", "leaf", "leaves", "foliage", "tree", "bush", "hedge", "plant", "flower", "moss",
                       "weed", "ivy", "bark", "palm", "fern", "veg", "shrub", "cactus", "vine", "branch"]),
    ("Ground/Dirt", ["dirt", "mud", "sand", "soil", "ground", "earth", "dust", "desert", "beach", "terrain", "field",
                     "lawn", "clay", "scrub", "hills", "hill", "meadow", "wetland", "mudbank", "dirttrack", "bchsand",
                     "uwsand", "uwgrav", "farm", "deshill", "dryhills", "canyon"]),
    ("Plaster/Wall", ["plaster", "wall", "walls", "stucco", "render", "paint", "painted", "wallpaper", "drywall"]),
]

CHAR_PARTS = r"^(?:p_)?(jbib|uppr|lowr|head|feet|accs|berd|hair|hand|teef|decl|task|eyes|lwrist|rwrist|hip|lw|rw|mask)_"
def tex_kind(name):
    n = name.lower()
    ws = words(n)
    if "normal" in ws or "nrm" in ws or "bump" in ws: return "normal"
    if "spec" in ws: return "spec"
    if re.search(r"(_n|_nm|_nrm|_norm|_normal|_bump|_b)$", n) or n.endswith("normal"): return "normal"
    if re.search(r"(_s|_sp|_spec|_specular)$", n): return "spec"
    return "diffuse"

def tex_base(name):
    return re.sub(r"(_n|_nm|_nrm|_norm|_normal|_bump|_b|_s|_sp|_spec|_specular)$", "", name.lower())

def tex_category(name, ytd):
    p = ytd.lower().replace("/", "\\")
    if "\\vehicles" in p or "vehicle" in os.path.basename(p) or "\\vehiclemods" in p: return "Vehicle"
    if "peds" in p or "\\componentpeds" in p or "\\streamedpeds" in p or "\\pedprops" in p: return "Characters"
    if re.match(CHAR_PARTS, name.lower()) or "overlay_txds" in p or "_tat_" in name.lower() or "freemode" in p: return "Characters"
    if re.search(r"\\[asgumc]s?_[mf]_[a-z]", p) or re.search(r"\\(mp|p)_[mf]_", p): return "Characters"
    if "scaleform" in p: return "UI"
    if "\\weapons" in p: return "Weapons"
    if "\\ui\\" in p or "frontend" in p or "minimap" in p or "\\script_txds" in p or "\\hud" in p: return "UI"
    base = tex_base(name)
    for cat, keys in TEX_RULES:
        if has(base, keys): return cat
    if "\\interiors\\" in p or base.startswith("v_") or "_int_" in p: return "Interior"
    if any(k in base for k in ("tpage", "_tp_", "build", "element", "bldg", "facade", "xref")): return "Buildings"
    if "lod" in words(base) or "slod" in base or "superlod" in base: return "LOD"
    if "\\props\\" in p or base.startswith("prop_"): return "Props"
    return "Misc"

def tex_tags(t, kind):
    tags = [kind]
    ws = words(t["name"])
    tags += [c for c in COLOURS if c in ws]
    p = t["ytd"].lower()
    if "dlcpacks" in p: tags.append("dlc")
    if "\\update\\" in p or p.startswith("update"): tags.append("update")
    if "\\interiors\\" in p: tags.append("interior")
    if t["alpha"]: tags.append("alpha")
    if "lod" in ws or "slod" in t["name"].lower(): tags.append("lod")
    if "emissive" in t["name"].lower(): tags.append("emissive")
    side = max(t["w"], t["h"])
    tags.append("large" if side >= 1024 else "small" if side <= 128 else "medium")
    return tags

def fmt_alpha(fmt):
    return fmt.upper() in ("DXT2", "DXT3", "DXT4", "DXT5", "A8R8G8B8", "A8B8G8R8", "A1R5G5B5", "A8", "BC7")

def load_textures(work):
    raw = os.path.join(work, "textures_raw.json")
    if os.path.exists(raw):
        return json.load(open(raw, encoding="utf-8"))
    # fallback: the Texture Finder CSV (same fields, no mips)
    import csv
    out = []
    for r in csv.DictReader(open(r"F:\GTA Models\Texture Finder\texture_index.csv", encoding="utf-8-sig")):
        f = r["format"].replace("D3DFMT_", "")
        out.append({"name": r["texture"], "ytd": r["path"], "w": int(r["width"]), "h": int(r["height"]), "fmt": f,
                    "alpha": fmt_alpha(f)})
    return out

# ======================= props =======================
PROP_RULES = [
    ("Doors", ["door", "doors", "gate", "garagedoor", "shutter", "~_dr_", "roller"]),
    ("Barriers/Traffic", ["barrier", "armco", "guardrail", "cone", "bollard", "traffic", "roadwork", "barricade", "trafficlight", "jersey",
                          "~roadcone", "crash"]),
    ("Fences", ["fence", "fencing", "railing", "railings", "rail", "chainlink", "picket", "~fnc"]),
    ("Signs", ["sign", "signs", "flag", "flags", "flyer", "flyers", "notice", "~sig", "billboard", "poster", "plaque", "banner", "~sign"]),
    ("Lighting", ["light", "lights", "lamp", "streetlight", "spotlight", "lantern", "chandelier", "bulb", "floodlight",
                  "neon", "~lamp", "~light"]),
    ("Vegetation", ["tree", "bush", "plant", "plants", "flower", "flowers", "grass", "veg", "palm", "cactus", "hedge",
                    "shrub", "fern", "weed", "pot_plant", "~plant", "~tree", "~bush", "log", "stump"]),
    ("Containers/Dumpsters", ["dumpster", "bin", "bins", "skip", "container", "crate", "crates", "box", "boxes",
                              "barrel", "barrels", "trash", "rubbish", "recycle", "~rub_", "bag", "bags", "sack",
                              "~cardbox", "case"]),
    ("Bathroom", ["toilet", "shower", "bath", "bathtub", "urinal", "towel", "basin", "sink", "~loo", "toiletpaper"]),
    ("Kitchen", ["kitchen", "fridge", "oven", "microwave", "cooker", "kettle", "toaster", "cup", "mug", "plate", "food",
                 "bottle", "can", "pan", "pot", "cutlery", "knife", "fork", "glass", "beer", "wine", "coffee", "cereal",
                 "burger", "pizza", "sandwich", "~food", "~drink"]),
    ("Office", ["office", "desk", "computer", "monitor", "keyboard", "printer", "filing", "folder", "laptop", "phone",
                "copier", "whiteboard", "pc", "paper", "papers", "binder", "~cs_", "pen", "stapler"]),
    ("Furniture", ["chair", "chairs", "table", "tables", "sofa", "couch", "bed", "bench", "stool", "shelf", "shelves",
                   "cabinet", "wardrobe", "drawer", "drawers", "armchair", "seat", "seats", "dresser", "bookcase",
                   "locker", "lockers", "cupboard", "rack", "unit", "~chair", "~table", "~sofa"]),
    ("Electrical", ["elec", "screen", "screens", "laptop", "console", "dock", "cctv", "camera", "~cam_", "electric", "electrical", "transformer", "powerbox", "fusebox", "wire", "wires", "cable",
                    "socket", "switch", "meter", "aircon", "fan", "tv", "radio", "speaker", "generator", "~elec",
                    "~ac_", "satdish", "antenna", "telegraph", "pylon", "powerpole"]),
    ("Industrial", ["pipe", "pipes", "tank", "pallet", "pallets", "crane", "forklift", "scaffold", "scaffolding",
                    "girder", "drum", "spool", "ind", "~ind_", "conveyor", "valve", "vent", "duct", "ladder", "tool",
                    "tools", "toolbox", "workbench", "compressor", "welder", "jack", "~cons_", "construction"]),
    ("Vehicle parts", ["wheel", "wheels", "tyre", "tyres", "tire", "tires", "engine", "bonnet", "exhaust", "rim",
                       "bumper", "~carpart", "~vehpart", "~car_", "~veh_"]),
    ("Weapons", ["weapon", "gun", "rifle", "pistol", "ammo", "~w_"]),
    ("Sports/Leisure", ["ball", "target", "trophy", "guitar", "ramp", "stunt", "~stt_", "~sr_prop", "golf", "tennis", "basketball", "gym", "weights", "skate", "bike", "bicycle", "surf",
                        "pool", "dart", "arcade", "slot", "casino", "~gym"]),
    ("Rocks/Nature", ["rock", "rocks", "boulder", "stone", "cliff"]),
    ("Money/Valuables", ["cash", "money", "dollar", "gold", "jewel", "necklace", "watch", "diamond", "coke", "meth",
                         "drug", "drugs", "weed", "~bkr_prop", "valuables", "safe", "vault"]),
    ("Interior parts", ["int", "chint", "shell", "structure", "stairs", "details", "detail", "style", "walls",
                        "floor", "ceiling", "~_int", "~int_", "rooms", "room", "~mph", "~mpa", "~mpapyacht"]),
]
MAP_PIECE = re.compile(r"^(?:[a-z]+_)?[a-z]{1,3}\d?_\d{1,2}[a-z]?_")      # cs2_01_land04, dt1_07_building2, hei_ss1_02_x

def is_prop(a):
    n = a["name"].lower()
    if a.get("type") == "mlo": return False
    if "lod" in words(n) or "slod" in n or "_lod" in n or n.endswith("lod"): return False
    if MAP_PIECE.match(n) and "prop" not in n: return False
    if re.match(r"^v_\d", n): return False                                 # interior shells (v_31_...)
    if any(k in n for k in ("cloudhat", "vfx_", "proxy", "_ovly", "ovrly", "_ov_", "blends", "_dtl", "decals",
                            "_reflect", "_shadow", "_occl", "_emissive", "_glow", "lightrays", "_refl")): return False
    lo, hi = a.get("bbMin"), a.get("bbMax")
    if lo and hi and max(hi[i] - lo[i] for i in range(3)) > 40: return False   # buildings / terrain
    return True

def prop_category(name):
    n = name.lower()
    for cat, keys in PROP_RULES:
        if has(n, keys): return cat
    return "Misc"

def prop_tags(a):
    n = a["name"].lower(); tags = []
    m = re.match(r"^([a-z0-9]+?)_", n)
    if m: tags.append(m.group(1))                                          # prefix: prop, v, hei, apa, bkr, ...
    p = a.get("ytyp", "").lower()
    if "dlcpacks" in p: tags.append("dlc")
    if "\\interiors\\" in p or n.startswith(("v_ilev", "v_res", "v_ret", "v_corp", "v_med", "v_serv")): tags.append("interior")
    lo, hi = a.get("bbMin"), a.get("bbMax")
    if lo and hi:
        ext = max(hi[i] - lo[i] for i in range(3))
        tags.append("small" if ext < 0.6 else "large" if ext > 3.0 else "medium")
    tags += [c for c in COLOURS if c in words(n)]
    return tags

# ======================= write =======================
def write_catalog(out_dir, stem, header, items_key, items, categories):
    os.makedirs(out_dir, exist_ok=True)
    doc = dict(header, categories=categories, **{items_key: items})
    text = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    if len(text.encode("utf-8")) <= SPLIT_BYTES:
        path = os.path.join(out_dir, stem + ".json")
        open(path, "w", encoding="utf-8").write(text)
        return [path]
    folder = os.path.join(out_dir, stem); os.makedirs(folder, exist_ok=True)
    files = []
    for c in categories:
        part = [i for i in items if i["category"] == c]
        fn = re.sub(r"[^a-z0-9]+", "_", c.lower()).strip("_") + ".json"
        open(os.path.join(folder, fn), "w", encoding="utf-8").write(
            json.dumps(dict(header, categories=[c], **{items_key: part}), separators=(",", ":"), ensure_ascii=False))
        files.append({"category": c, "file": fn, "count": len(part)})
    open(os.path.join(folder, "index.json"), "w", encoding="utf-8").write(json.dumps(dict(header, categories=categories, parts=files), indent=1))
    return [folder]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default=os.path.join(HERE, "work"))
    ap.add_argument("--out", default=os.path.join(ROOT, "data"))
    args = ap.parse_args()
    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()

    # textures
    tex = []
    for t in load_textures(args.work):
        kind = tex_kind(t["name"])
        alpha = bool(t.get("alpha", fmt_alpha(t["fmt"])))
        e = {"name": t["name"], "ytd": t["ytd"], "w": t["w"], "h": t["h"], "fmt": t["fmt"],
             "category": tex_category(t["name"], t["ytd"]), "alpha": alpha}
        e["tags"] = tex_tags(e, kind)
        tex.append(e)
    tcats = [c for c, _ in TEX_RULES] + ["Interior", "Buildings", "Props", "LOD", "Vehicle", "Characters", "Weapons", "UI", "Misc"]
    hdr = {"version": 1, "kind": "textures", "game": "GTA V", "name": "GTA V Textures", "generated": now}
    print("textures:", len(tex), "->", write_catalog(args.out, "gta_texture_catalog", hdr, "textures", tex, tcats))
    print("  by category:", {c: sum(1 for t in tex if t["category"] == c) for c in tcats})

    # props
    raw = os.path.join(args.work, "props_raw.json")
    if os.path.exists(raw):
        seen, props = set(), []
        for a in json.load(open(raw, encoding="utf-8")):
            n = a.get("name")
            if not n or n.lower() in seen or not is_prop(a): continue
            seen.add(n.lower())
            props.append({"name": n, "category": prop_category(n), "tags": prop_tags(a),
                          "bbMin": a["bbMin"], "bbMax": a["bbMax"], "ytyp": a["ytyp"]})
        props.sort(key=lambda p: p["name"].lower())
        pcats = [c for c, _ in PROP_RULES] + ["Misc"]
        hdr = {"version": 1, "kind": "props", "game": "GTA V", "name": "GTA V Props", "generated": now}
        print("props:", len(props), "->", write_catalog(args.out, "gta_prop_catalog", hdr, "props", props, pcats))
        print("  by category:", {c: sum(1 for p in props if p["category"] == c) for c in pcats})

if __name__ == "__main__":
    main()
