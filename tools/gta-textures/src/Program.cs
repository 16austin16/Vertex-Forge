// vf-gtatex - GTA V texture / prop helper for Vertex Forge (built on CodeWalker.Core).
// Every command prints exactly one JSON object to stdout; exit code 0 = ok, 1 = error ({ok:false, error}).
// Anything CodeWalker writes to the console goes to stderr, so stdout stays clean.
//   vf-gtatex check        --game <dir>
//   vf-gtatex index        --game <dir> --out <file.json> [--models]
//   vf-gtatex props        --game <dir> --out <file.json>
//   vf-gtatex export       --game <dir> --ytd <path> --name <tex> --out <file> [--format dds|png]
//   vf-gtatex export-batch --game <dir> --list <list.json> --outdir <dir> [--format dds|png]
//   vf-gtatex convert      --in <file-or-folder> [--out <folder>]   (CodeWalker XML -> binary .ydr/.ybn/.ytyp/.ymap/...; no game needed)
//   vf-gtatex serve        [--game <dir>]   (JSON lines on stdin/stdout, keeps the game archives loaded)
//   vf-gtatex model        --game <dir> --name <archetype> --out <file.json> [--texsize 256]   (prop mesh + textures for previews)
//   vf-gtatex locate       --game <dir> --name <archetype> [--cache <file>]   (where the game maps place a model)
//   vf-gtatex version
// <path> is the container's path inside the game archives as CodeWalker gives it, e.g.
// "x64a.rpf\textures\analogueoverlay.ytd" (forward slashes and any letter case are accepted). .ydr / .yft paths
// work too (their embedded texture dictionary).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Xml;
using CodeWalker.GameFiles;
using CodeWalker.Utils;

namespace VfGtaTex
{
    static class Program
    {
        static TextWriter Stdout;

        static int Main(string[] argv)
        {
            Stdout = Console.Out;
            Console.SetOut(Console.Error);              // CodeWalker / runtime chatter -> stderr
            try
            {
                if (argv.Length == 0) throw new ArgumentException("usage: vf-gtatex check|index|props|export|export-batch --game <dir> ...");
                var cmd = argv[0].ToLowerInvariant();
                var a = ParseArgs(argv.Skip(1).ToArray());
                JsonObject result = cmd switch
                {
                    "check" => Check(a),
                    "index" => Index(a),
                    "props" => Props(a),
                    "export" => Export(a),
                    "export-batch" => ExportBatch(a),
                    "convert" => Convert(a),
                    "model" => Model(a),
                    "locate" => Locate(a),
                    "serve" => Serve(a),
                    "version" => new JsonObject { ["ok"] = true, ["version"] = Version },
                    _ => throw new ArgumentException("unknown command: " + cmd)
                };
                if (result == null) return 0; // serve
                Emit(result);
                return (bool?)result["ok"] == false ? 1 : 0;
            }
            catch (Exception ex)
            {
                Emit(new JsonObject { ["ok"] = false, ["error"] = ex.Message });
                return 1;
            }
        }

        const string Version = "1.3.0";

        static void Emit(JsonObject o)
        {
            Stdout.WriteLine(o.ToJsonString());
            Stdout.Flush();
        }

        static Dictionary<string, string> ParseArgs(string[] args)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < args.Length; i++)
            {
                if (!args[i].StartsWith("--")) throw new ArgumentException("unexpected argument: " + args[i]);
                var k = args[i].Substring(2);
                if (i + 1 < args.Length && !args[i + 1].StartsWith("--")) d[k] = args[++i]; else d[k] = "true";
            }
            return d;
        }

        static string Req(Dictionary<string, string> a, string k) =>
            a.TryGetValue(k, out var v) && v != "true" && v.Length > 0 ? v : throw new ArgumentException("missing --" + k);

        // ---------------- game access ----------------
        static string GameDir(Dictionary<string, string> a)
        {
            var g = Path.GetFullPath(Req(a, "game"));
            if (!Directory.Exists(g)) throw new ArgumentException("game folder not found: " + g);
            if (!File.Exists(Path.Combine(g, "GTA5.exe")) && !File.Exists(Path.Combine(g, "GTA5_Enhanced.exe")))
                throw new ArgumentException("no GTA5.exe or GTA5_Enhanced.exe in " + g);
            return g;
        }

        static void LoadKeys(string game)
        {
            try { CwCompat.LoadKeys(game, Gen9(game)); }
            catch (Exception ex) { throw new Exception("could not load the game's decryption keys: " + ex.Message); }
            if (GTA5Keys.PC_AES_KEY == null) throw new Exception("could not load the game's decryption keys");
        }

        // Enhanced edition (gen9) ships GTA5_Enhanced.exe instead of GTA5.exe
        static bool Gen9(string game) => !File.Exists(Path.Combine(game, "GTA5.exe")) && File.Exists(Path.Combine(game, "GTA5_Enhanced.exe"));
        static string GameExe(string game) => Path.Combine(game, Gen9(game) ? "GTA5_Enhanced.exe" : "GTA5.exe");

        static RpfManager _rm; static string _rmGame;
        static RpfManager OpenGame(string game)
        {
            if (_rm != null && string.Equals(_rmGame, game, StringComparison.OrdinalIgnoreCase)) return _rm;
            LoadKeys(game);
            var rm = new RpfManager();
            CwCompat.InitRpf(rm, game, Gen9(game), s => { }, s => Console.Error.WriteLine(s));
            _rm = rm; _rmGame = game;
            return rm;
        }

        static string NormPath(string p) => p.Replace('/', '\\').Trim('\\').ToLowerInvariant();

        static TextureDictionary LoadDict(RpfManager rm, string path)
        {
            var e = rm.GetEntry(NormPath(path)) as RpfFileEntry;
            if (e == null) throw new Exception("not found in the game archives: " + path);
            return LoadDict(e);
        }

        static TextureDictionary LoadDict(RpfFileEntry e)
        {
            var data = e.File.ExtractFile(e);
            if (data == null) return null;
            switch (Path.GetExtension(e.Name).ToLowerInvariant())
            {
                case ".ytd": { var f = new YtdFile(); f.Load(data, e); return f.TextureDict; }
                case ".ydr": { var f = new YdrFile(); f.Load(data, e); return f.Drawable?.ShaderGroup?.TextureDictionary; }
                case ".yft": { var f = new YftFile(); f.Load(data, e); return f.Fragment?.Drawable?.ShaderGroup?.TextureDictionary; }
                default: throw new Exception("not a texture container (.ytd/.ydr/.yft): " + e.Path);
            }
        }

        static IEnumerable<Texture> Textures(TextureDictionary td) =>
            td?.Textures?.data_items?.Where(t => t != null) ?? Enumerable.Empty<Texture>();

        static string Fmt(Texture t) => t.Format.ToString().Replace("D3DFMT_", "");

        /// whether the format can carry alpha (no decoding)
        static bool FormatAlpha(Texture t)
        {
            var f = Fmt(t).ToUpperInvariant();
            return f is "DXT2" or "DXT3" or "DXT4" or "DXT5" or "A8R8G8B8" or "A8B8G8R8" or "A1R5G5B5" or "A8" or "BC7";
        }

        /// whether the top mip has any non-opaque pixel
        static bool PixelAlpha(byte[] bgra)
        {
            for (int i = 3; i < bgra.Length; i += 4) if (bgra[i] != 255) return true;
            return false;
        }

        // ---------------- commands ----------------
        static JsonObject Check(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            LoadKeys(game);
            var vi = FileVersionInfo.GetVersionInfo(GameExe(game));
            return new JsonObject
            {
                ["ok"] = true,
                ["version"] = vi.FileVersion ?? vi.ProductVersion ?? "",
                ["keys"] = true,
                ["tool"] = "vf-gtatex " + typeof(Program).Assembly.GetName().Version?.ToString(3)
            };
        }

        static JsonObject Index(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            var outPath = Path.GetFullPath(Req(a, "out"));
            var exts = a.ContainsKey("models") ? new[] { ".ytd", ".ydr", ".yft" } : new[] { ".ytd" };
            var rm = OpenGame(game);
            var sw = Stopwatch.StartNew();
            int count = 0, files = 0, failed = 0;
            Directory.CreateDirectory(Path.GetDirectoryName(outPath));
            using (var fs = File.Create(outPath))
            using (var w = new Utf8JsonWriter(fs))
            {
                w.WriteStartArray();
                foreach (var rpf in rm.AllRpfs)
                {
                    if (rpf.AllEntries == null) continue;
                    foreach (var en in rpf.AllEntries)
                    {
                        if (en is not RpfFileEntry e) continue;
                        if (!exts.Contains(Path.GetExtension(e.Name).ToLowerInvariant())) continue;
                        TextureDictionary td;
                        try { td = LoadDict(e); } catch { failed++; continue; }
                        if (td == null) continue;
                        files++;
                        foreach (var t in Textures(td))
                        {
                            w.WriteStartObject();
                            w.WriteString("name", t.Name);
                            w.WriteString("ytd", e.Path);
                            w.WriteNumber("w", t.Width);
                            w.WriteNumber("h", t.Height);
                            w.WriteString("fmt", Fmt(t));
                            w.WriteNumber("mips", t.Levels);
                            w.WriteBoolean("alpha", FormatAlpha(t));
                            w.WriteEndObject();
                            count++;
                        }
                        if (files % 500 == 0) { w.Flush(); Console.Error.WriteLine($"{files} containers, {count} textures, {sw.Elapsed.TotalSeconds:0}s"); }
                    }
                }
                w.WriteEndArray();
            }
            return new JsonObject
            {
                ["ok"] = true, ["file"] = outPath, ["textures"] = count, ["containers"] = files,
                ["unreadable"] = failed, ["seconds"] = Math.Round(sw.Elapsed.TotalSeconds, 1),
                ["alpha"] = "from the texture format; export reports the real pixel alpha"
            };
        }

        /// every archetype in every .ytyp: [{name, ytyp, type, bbMin, bbMax, lodDist, drawable, txd}]
        static JsonObject Props(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            var outPath = Path.GetFullPath(Req(a, "out"));
            var rm = OpenGame(game);
            var sw = Stopwatch.StartNew();
            // archetype / texture dictionary names are stored as hashes: seed the name index from every model and
            // texture dictionary file name in the archives (archetypes are named after their drawable)
            foreach (var rpf in rm.AllRpfs)
            {
                if (rpf.AllEntries == null) continue;
                foreach (var en in rpf.AllEntries)
                {
                    if (en is not RpfFileEntry fe) continue;
                    var ext = Path.GetExtension(fe.Name).ToLowerInvariant();
                    if (ext is ".ydr" or ".yft" or ".ydd" or ".ytd" or ".ybn")
                    {
                        var n = Path.GetFileNameWithoutExtension(fe.Name).ToLowerInvariant();
                        JenkIndex.Ensure(n);
                        if (n.EndsWith("_hi")) JenkIndex.Ensure(n.Substring(0, n.Length - 3));
                    }
                }
            }
            int count = 0, files = 0, failed = 0, unnamed = 0;
            Directory.CreateDirectory(Path.GetDirectoryName(outPath));
            using (var fs = File.Create(outPath))
            using (var w = new Utf8JsonWriter(fs))
            {
                w.WriteStartArray();
                foreach (var rpf in rm.AllRpfs)
                {
                    if (rpf.AllEntries == null) continue;
                    foreach (var en in rpf.AllEntries)
                    {
                        if (en is not RpfFileEntry e || !e.Name.EndsWith(".ytyp", StringComparison.OrdinalIgnoreCase)) continue;
                        YtypFile y;
                        try { var data = e.File.ExtractFile(e); if (data == null) continue; y = new YtypFile(); y.Load(data, e); }
                        catch { failed++; continue; }
                        if (y.AllArchetypes == null) continue;
                        files++;
                        foreach (var arch in y.AllArchetypes)
                        {
                            if (arch == null) continue;
                            var b = arch._BaseArchetypeDef;
                            var name = JenkIndex.TryGetString(b.name.Hash);
                            if (string.IsNullOrEmpty(name)) { unnamed++; name = null; }
                            w.WriteStartObject();
                            if (name != null) w.WriteString("name", name); else w.WriteNull("name");
                            w.WriteNumber("hash", b.name.Hash);
                            w.WriteString("ytyp", e.Path);
                            w.WriteString("type", arch is MloArchetype ? "mlo" : arch is TimeArchetype ? "time" : "base");
                            w.WriteStartArray("bbMin"); w.WriteNumberValue(Math.Round(b.bbMin.X, 3)); w.WriteNumberValue(Math.Round(b.bbMin.Y, 3)); w.WriteNumberValue(Math.Round(b.bbMin.Z, 3)); w.WriteEndArray();
                            w.WriteStartArray("bbMax"); w.WriteNumberValue(Math.Round(b.bbMax.X, 3)); w.WriteNumberValue(Math.Round(b.bbMax.Y, 3)); w.WriteNumberValue(Math.Round(b.bbMax.Z, 3)); w.WriteEndArray();
                            w.WriteNumber("lodDist", Math.Round(b.lodDist, 1));
                            var txd = JenkIndex.TryGetString(b.textureDictionary.Hash);
                            if (!string.IsNullOrEmpty(txd)) w.WriteString("txd", txd); else w.WriteNull("txd");
                            w.WriteEndObject();
                            count++;
                        }
                    }
                }
                w.WriteEndArray();
            }
            return new JsonObject
            {
                ["ok"] = true, ["file"] = outPath, ["archetypes"] = count, ["ytyps"] = files,
                ["unnamed"] = unnamed, ["unreadable"] = failed, ["seconds"] = Math.Round(sw.Elapsed.TotalSeconds, 1)
            };
        }

        static string FormatArg(Dictionary<string, string> a, string outFile = null)
        {
            string f;
            if (a.TryGetValue("format", out var v)) f = v.ToLowerInvariant();
            else if (outFile != null && Path.GetExtension(outFile).Equals(".png", StringComparison.OrdinalIgnoreCase)) f = "png";
            else f = "dds";
            if (f != "dds" && f != "png") throw new ArgumentException("--format must be dds or png");
            return f;
        }

        static JsonObject WriteTexture(Texture t, string file, string format)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
            byte[] px = null;
            try { px = DDSIO.GetPixels(t, 0); } catch { }                        // BGRA, top mip
            bool alpha = px != null ? PixelAlpha(px) : FormatAlpha(t);
            if (format == "png")
            {
                if (px == null) throw new Exception("could not decode " + t.Name + " (" + Fmt(t) + ")");
                Png.Write(file, t.Width, t.Height, px);
            }
            else File.WriteAllBytes(file, DDSIO.GetDDSFile(t));
            return new JsonObject
            {
                ["file"] = Path.GetFullPath(file), ["w"] = t.Width, ["h"] = t.Height, ["fmt"] = Fmt(t),
                ["mips"] = t.Levels, ["alpha"] = alpha
            };
        }

        static Texture Find(TextureDictionary td, string name) =>
            Textures(td).FirstOrDefault(t => string.Equals(t.Name, name, StringComparison.OrdinalIgnoreCase));

        static JsonObject Export(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            var ytd = Req(a, "ytd"); var name = Req(a, "name"); var outFile = Req(a, "out");
            var format = FormatArg(a, outFile);
            var rm = OpenGame(game);
            var t = Find(LoadDict(rm, ytd), name) ?? throw new Exception($"texture '{name}' not found in {ytd}");
            var r = WriteTexture(t, outFile, format);
            var o = new JsonObject { ["ok"] = true };
            foreach (var kv in r.ToList()) { r.Remove(kv.Key); o[kv.Key] = kv.Value; }
            return o;
        }

        static JsonObject ExportBatch(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            var list = JsonNode.Parse(File.ReadAllText(Req(a, "list")))?.AsArray() ?? throw new ArgumentException("--list must be a JSON array");
            var outdir = Path.GetFullPath(Req(a, "outdir"));
            var format = FormatArg(a);
            var rm = OpenGame(game);
            var files = new JsonArray(); var failed = new JsonArray();
            var groups = list.Select(n => (ytd: (string)n?["ytd"] ?? "", name: (string)n?["name"] ?? ""))
                             .GroupBy(x => NormPath(x.ytd));                   // one extraction per container
            foreach (var g in groups)
            {
                TextureDictionary td = null; string err = null;
                try { td = LoadDict(rm, g.Key); } catch (Exception ex) { err = ex.Message; }
                foreach (var (ytd, name) in g)
                {
                    try
                    {
                        if (err != null) throw new Exception(err);
                        if (name.Length == 0) throw new Exception("missing name");
                        var t = Find(td, name) ?? throw new Exception($"texture '{name}' not found");
                        // <outdir>/<container name>/<texture>.<format>  (texture names repeat across dictionaries)
                        var file = Path.Combine(outdir, Path.GetFileNameWithoutExtension(g.Key), t.Name + "." + format);
                        var r = WriteTexture(t, file, format);
                        r["ytd"] = ytd; r["name"] = t.Name;
                        files.Add(r);
                    }
                    catch (Exception ex) { failed.Add(new JsonObject { ["ytd"] = ytd, ["name"] = name, ["error"] = ex.Message }); }
                }
            }
            return new JsonObject { ["ok"] = failed.Count == 0, ["files"] = files, ["failed"] = failed };
        }

        // ---------------- convert: CodeWalker XML -> binary game files ----------------
        static readonly string[] XmlSuffixes = { ".ydr.xml", ".ybn.xml", ".ytd.xml", ".ydd.xml", ".yft.xml", ".ytyp.xml", ".ymap.xml", ".ymf.xml", ".ymt.xml", ".pso.xml", ".rbf.xml" };

        static JsonObject Convert(Dictionary<string, string> a)
        {
            var input = Path.GetFullPath(Req(a, "in"));
            var isDir = Directory.Exists(input);
            if (!isDir && !File.Exists(input)) throw new ArgumentException("not found: " + input);
            var files = isDir
                ? Directory.EnumerateFiles(input, "*.xml", SearchOption.AllDirectories).Where(f => XmlSuffixes.Any(x => f.ToLowerInvariant().EndsWith(x))).OrderBy(f => f).ToList()
                : new List<string> { input };
            var baseDir = isDir ? input : Path.GetDirectoryName(input);
            var outDir = a.TryGetValue("out", out var od) && od != "true" ? Path.GetFullPath(od) : baseDir;
            var ok = new JsonArray();
            var failed = new JsonArray();
            foreach (var fpath in files)
            {
                try
                {
                    var fnamel = Path.GetFileName(fpath).ToLowerInvariant();
                    var mformat = XmlMeta.GetXMLFormat(fnamel, out int trimlength);
                    // CodeWalker convention: textures for foo.ydr.xml live in the folder "foo" next to it
                    var fpathin = fpath.Substring(0, fpath.Length - trimlength);
                    fpathin = Path.Combine(Path.GetDirectoryName(fpathin), Path.GetFileNameWithoutExtension(fpathin));
                    var doc = new XmlDocument();
                    doc.LoadXml(File.ReadAllText(fpath));
                    var data = XmlMeta.GetData(doc, mformat, fpathin);
                    if (data == null || data.Length == 0) throw new InvalidDataException("CodeWalker returned no data (schema not supported or XML invalid)");
                    var rel = Path.GetRelativePath(baseDir, fpath);
                    var outPath = Path.Combine(outDir, rel.Substring(0, rel.Length - trimlength));
                    Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                    File.WriteAllBytes(outPath, data);
                    ok.Add(new JsonObject { ["in"] = fpath, ["out"] = outPath, ["bytes"] = data.Length, ["format"] = mformat.ToString() });
                    Console.Error.WriteLine($"converted {rel} ({data.Length} bytes)");
                }
                catch (Exception ex)
                {
                    failed.Add(new JsonObject { ["in"] = fpath, ["error"] = ex.Message });
                    Console.Error.WriteLine($"FAILED {fpath}: {ex}");
                }
            }
            return new JsonObject { ["ok"] = failed.Count == 0, ["count"] = ok.Count, ["files"] = ok, ["failed"] = failed };
        }

        // ---------------- serve: JSON lines, keeps state between requests ----------------
        static JsonObject Serve(Dictionary<string, string> a)
        {
            a.TryGetValue("game", out var game);
            string line;
            var stdin = Console.In;
            while ((line = stdin.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                JsonNode req = null;
                JsonObject res;
                try
                {
                    req = JsonNode.Parse(line);
                    var cmd = ((string)req["cmd"] ?? "").ToLowerInvariant();
                    if (cmd == "quit") break;
                    var args = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var kv in req.AsObject())
                        if (kv.Key != "cmd" && kv.Key != "id" && kv.Value != null) args[kv.Key] = kv.Value is JsonValue v ? v.ToString() : kv.Value.ToJsonString();
                    if (!args.ContainsKey("game") && !string.IsNullOrEmpty(game) && game != "true") args["game"] = game;
                    res = cmd switch
                    {
                        "check" => Check(args),
                        "export" => Export(args),
                        "export-batch" => ExportBatch(args),
                        "convert" => Convert(args),
                        "locate" => Locate(args),
                        "model" => Model(args),
                        "version" => new JsonObject { ["ok"] = true, ["version"] = Version },
                        _ => throw new ArgumentException("unknown command: " + cmd),
                    };
                }
                catch (Exception ex) { res = new JsonObject { ["ok"] = false, ["error"] = ex.Message }; }
                res["id"] = req?["id"]?.DeepClone();
                Emit(res);
            }
            return null;
        }

        // ---------------- model: prop geometry + textures for previews ----------------
        static Dictionary<string, RpfFileEntry> _models; static RpfManager _modelsFor;

        static RpfFileEntry FindModel(RpfManager rm, string name)
        {
            if (_models == null || _modelsFor != rm)
            {
                _models = new Dictionary<string, RpfFileEntry>(StringComparer.OrdinalIgnoreCase);
                foreach (var rpf in rm.AllRpfs)
                {
                    if (rpf.AllEntries == null) continue;
                    foreach (var e in rpf.AllEntries)
                    {
                        if (e is not RpfFileEntry fe) continue;
                        var n = fe.NameLower;
                        bool ydr = n.EndsWith(".ydr"), yft = n.EndsWith(".yft");
                        if (!ydr && !yft) continue;
                        var key = n.Substring(0, n.Length - 4);
                        // prefer .ydr, and the first (base game) copy of a name
                        if (!_models.TryGetValue(key, out var have) || (ydr && have.NameLower.EndsWith(".yft"))) _models[key] = fe;
                    }
                }
                _modelsFor = rm;
            }
            _models.TryGetValue(name, out var found);
            return found;
        }

        static float ReadComp(byte[] b, int off, VertexComponentType t, int k)
        {
            switch (t)
            {
                case VertexComponentType.Float: case VertexComponentType.Float2: case VertexComponentType.Float3: case VertexComponentType.Float4:
                    return BitConverter.ToSingle(b, off + k * 4);
                case VertexComponentType.Half2: case VertexComponentType.Half4:
                    return (float)BitConverter.ToHalf(b, off + k * 2);
                case VertexComponentType.RGBA8SNorm:
                    return Math.Max(-1f, (sbyte)b[off + k] / 127f);
                case VertexComponentType.Colour: case VertexComponentType.UByte4:
                    return b[off + k] / 255f;
                default: return 0f;
            }
        }

        static JsonObject Model(Dictionary<string, string> a)
        {
            var rm = OpenGame(GameDir(a));
            var name = Req(a, "name").ToLowerInvariant();
            var outFile = Req(a, "out");
            int texSize = a.TryGetValue("texsize", out var ts) && int.TryParse(ts, out var tsv) ? tsv : 256;
            var entry = FindModel(rm, name) ?? throw new ArgumentException($"no .ydr/.yft named '{name}' in the game files");
            DrawableBase d = null;
            LightAttributes[] lightAttrs;
            if (entry.NameLower.EndsWith(".ydr")) { var dr = rm.GetFile<YdrFile>(entry)?.Drawable; d = dr; lightAttrs = dr?.LightAttributes?.data_items; }
            else { var fr = rm.GetFile<YftFile>(entry)?.Fragment; d = fr?.Drawable; lightAttrs = fr?.LightAttributes?.data_items; }
            if (d == null) throw new InvalidDataException("could not read " + entry.Path);

            var models = d.DrawableModels?.High ?? d.AllModels;
            if (models == null || models.Length == 0) throw new InvalidDataException("model has no geometry: " + entry.Path);
            uint diffuseHash = JenkHash.GenHash("diffusesampler");
            var meshes = new JsonArray();
            var texNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var mn = new float[] { float.MaxValue, float.MaxValue, float.MaxValue };
            var mx = new float[] { float.MinValue, float.MinValue, float.MinValue };
            int totalTris = 0;
            foreach (var model in models)
            {
                if (model?.Geometries == null) continue;
                foreach (var g in model.Geometries)
                {
                    var vd = g?.VertexData;
                    var info = vd?.Info;
                    var idx = g?.IndexBuffer?.Indices;
                    if (vd?.VertexBytes == null || info == null || idx == null || vd.VertexCount == 0) continue;
                    if (((info.Flags >> 0) & 1) == 0) continue; // no position
                    int stride = vd.VertexStride, n = vd.VertexCount;
                    var b = vd.VertexBytes;
                    int pOff = info.GetComponentOffset(0); var pT = info.GetComponentType(0);
                    bool hasN = ((info.Flags >> 3) & 1) == 1; int nOff = hasN ? info.GetComponentOffset(3) : 0; var nT = hasN ? info.GetComponentType(3) : VertexComponentType.Nothing;
                    bool hasUV = ((info.Flags >> 6) & 1) == 1; int uOff = hasUV ? info.GetComponentOffset(6) : 0; var uT = hasUV ? info.GetComponentType(6) : VertexComponentType.Nothing;
                    var pos = new float[n * 3]; var nrm = new float[n * 3]; var uv = new float[n * 2];
                    for (int i = 0; i < n; i++)
                    {
                        int o = i * stride;
                        for (int k = 0; k < 3; k++)
                        {
                            float v = ReadComp(b, o + pOff, pT, k);
                            pos[i * 3 + k] = v;
                            if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v;
                            if (hasN) nrm[i * 3 + k] = ReadComp(b, o + nOff, nT, k);
                        }
                        if (hasUV) { uv[i * 2] = ReadComp(b, o + uOff, uT, 0); uv[i * 2 + 1] = ReadComp(b, o + uOff, uT, 1); }
                    }
                    string tex = null;
                    var prm = g.Shader?.ParametersList;
                    if (prm?.Parameters != null && prm.Hashes != null)
                        for (int i = 0; i < prm.Parameters.Length && i < prm.Hashes.Length; i++)
                            if ((uint)prm.Hashes[i] == diffuseHash && prm.Parameters[i]?.Data is TextureBase tb && !string.IsNullOrEmpty(tb.Name)) { tex = tb.Name; break; }
                    if (tex != null) texNames.Add(tex);
                    var idxBytes = new byte[idx.Length * 2];
                    Buffer.BlockCopy(idx, 0, idxBytes, 0, idxBytes.Length);
                    totalTris += idx.Length / 3;
                    meshes.Add(new JsonObject
                    {
                        ["pos"] = B64(pos), ["nrm"] = hasN ? B64(nrm) : null, ["uv"] = hasUV ? B64(uv) : null,
                        ["idx"] = System.Convert.ToBase64String(idxBytes), ["texture"] = tex,
                        ["shader"] = g.Shader?.FileName.ToString(),
                    });
                }
            }
            // textures embedded in the model (others live in a .ytd; the app resolves those by name)
            var textures = new JsonObject();
            var td = d.ShaderGroup?.TextureDictionary;
            if (td != null)
                foreach (var t in Textures(td))
                {
                    if (t == null || !texNames.Contains(t.Name)) continue;
                    try
                    {
                        int mip = 0, w = t.Width, h = t.Height;
                        while (mip + 1 < t.Levels && Math.Max(w, h) > texSize) { mip++; w = Math.Max(1, w / 2); h = Math.Max(1, h / 2); }
                        var px = DDSIO.GetPixels(t, mip);
                        var tmp = Path.GetTempFileName();
                        try { Png.Write(tmp, w, h, px); textures[t.Name] = new JsonObject { ["png"] = System.Convert.ToBase64String(File.ReadAllBytes(tmp)), ["w"] = w, ["h"] = h }; }
                        finally { File.Delete(tmp); }
                    }
                    catch (Exception ex) { Console.Error.WriteLine($"texture {t.Name}: {ex.Message}"); }
                }
            var lights = new JsonArray();
            foreach (var l in lightAttrs ?? Array.Empty<LightAttributes>())
            {
                var p = l.Position; var dir = l.Direction;
                Bone bone = null;
                if (d.Skeleton?.BonesMap?.TryGetValue(l.BoneId, out bone) == true && bone != null) // lights can hang on a bone
                {
                    p = SharpDX.Vector3.TransformCoordinate(p, bone.AbsTransform);
                    dir = SharpDX.Vector3.TransformNormal(dir, bone.AbsTransform);
                }
                lights.Add(new JsonObject
                {
                    ["type"] = l.Type.ToString(), ["position"] = new JsonArray(p.X, p.Y, p.Z), ["direction"] = new JsonArray(dir.X, dir.Y, dir.Z),
                    ["colour"] = new JsonArray((int)l.ColorR, (int)l.ColorG, (int)l.ColorB), ["intensity"] = l.Intensity, ["falloff"] = l.Falloff,
                    ["exponent"] = l.FalloffExponent, ["outer"] = l.ConeOuterAngle, ["extent"] = l.Extent.X, ["flags"] = l.Flags, ["timeFlags"] = l.TimeFlags,
                });
            }
            var doc = new JsonObject
            {
                ["lights"] = lights,
                ["ok"] = true, ["name"] = name, ["file"] = entry.Path, ["tris"] = totalTris,
                ["bbMin"] = new JsonArray(mn[0], mn[1], mn[2]), ["bbMax"] = new JsonArray(mx[0], mx[1], mx[2]),
                ["meshes"] = meshes, ["textures"] = textures,
            };
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outFile)));
            File.WriteAllText(outFile, doc.ToJsonString());
            return new JsonObject { ["ok"] = true, ["file"] = Path.GetFullPath(outFile), ["model"] = entry.Path, ["meshes"] = meshes.Count, ["tris"] = totalTris, ["embeddedTextures"] = textures.Count };
        }

        // ---------------- locate: where do the game's map files place a model? ----------------
        sealed class Placement
        {
            public uint Hash; public string Ymap; public float X, Y, Z, QW, QX, QY, QZ, SXY, SZ; public byte Lod; public bool Mlo;
        }

        static Dictionary<uint, List<Placement>> _placements; static string _placementsKey;

        static string GameStamp(string game)
        {
            var fi = new FileInfo(GameExe(game));
            // updates replace update.rpf too, so include it in the stamp
            var upd = new FileInfo(Path.Combine(game, "update", "update.rpf"));
            return $"v1|{game.ToLowerInvariant()}|{fi.Length}|{fi.LastWriteTimeUtc.Ticks}|{(upd.Exists ? upd.LastWriteTimeUtc.Ticks : 0)}";
        }

        static Dictionary<uint, List<Placement>> Placements(string game, string cacheFile)
        {
            var stamp = GameStamp(game);
            if (_placements != null && _placementsKey == stamp) return _placements;
            var map = LoadPlacements(cacheFile, stamp);
            if (map == null)
            {
                var rm = OpenGame(game);
                map = new Dictionary<uint, List<Placement>>();
                int files = 0, errors = 0;
                foreach (var rpf in rm.AllRpfs)
                {
                    if (rpf.AllEntries == null) continue;
                    foreach (var e in rpf.AllEntries)
                    {
                        if (e is not RpfFileEntry fe || !fe.NameLower.EndsWith(".ymap")) continue;
                        try
                        {
                            var y = rm.GetFile<YmapFile>(fe);
                            var label = fe.NameLower.Substring(0, fe.NameLower.Length - 5);
                            if (y?.CEntityDefs != null) foreach (var ce in y.CEntityDefs) AddPlacement(map, label, ce, false);
                            if (y?.CMloInstanceDefs != null) foreach (var mi in y.CMloInstanceDefs) AddPlacement(map, label, mi.CEntityDef, true);
                            if (++files % 500 == 0) Console.Error.WriteLine($"indexed {files} map files");
                        }
                        catch { errors++; }
                    }
                }
                Console.Error.WriteLine($"placements: {files} map files, {errors} unreadable");
                SavePlacements(cacheFile, stamp, map);
            }
            _placements = map; _placementsKey = stamp;
            return map;
        }

        static void AddPlacement(Dictionary<uint, List<Placement>> map, string ymap, CEntityDef ce, bool mlo)
        {
            var r = ce.rotation;
            // CEntityDef rotations are stored inverted; CMloInstanceDef rotations are stored as-is
            var p = new Placement
            {
                Hash = ce.archetypeName.Hash, Ymap = ymap, X = ce.position.X, Y = ce.position.Y, Z = ce.position.Z,
                QW = r.W, QX = mlo ? r.X : -r.X, QY = mlo ? r.Y : -r.Y, QZ = mlo ? r.Z : -r.Z,
                SXY = ce.scaleXY, SZ = ce.scaleZ, Lod = (byte)ce.lodLevel, Mlo = mlo,
            };
            if (!map.TryGetValue(p.Hash, out var l)) map[p.Hash] = l = new List<Placement>(1);
            // the same entity often exists in several patch layers: keep the last one
            for (int i = 0; i < l.Count; i++)
                if (Math.Abs(l[i].X - p.X) < 0.02f && Math.Abs(l[i].Y - p.Y) < 0.02f && Math.Abs(l[i].Z - p.Z) < 0.02f && l[i].Lod == p.Lod) { l[i] = p; return; }
            l.Add(p);
        }

        static Dictionary<uint, List<Placement>> LoadPlacements(string file, string stamp)
        {
            if (string.IsNullOrEmpty(file) || !File.Exists(file)) return null;
            try
            {
                using var br = new BinaryReader(new BufferedStream(File.OpenRead(file), 1 << 20));
                if (br.ReadString() != "VFPLACE1" || br.ReadString() != stamp) return null;
                int nNames = br.ReadInt32();
                var names = new string[nNames];
                for (int i = 0; i < nNames; i++) names[i] = br.ReadString();
                int n = br.ReadInt32();
                var map = new Dictionary<uint, List<Placement>>();
                for (int i = 0; i < n; i++)
                {
                    var p = new Placement { Hash = br.ReadUInt32(), Ymap = names[br.ReadInt32()], X = br.ReadSingle(), Y = br.ReadSingle(), Z = br.ReadSingle(), QW = br.ReadSingle(), QX = br.ReadSingle(), QY = br.ReadSingle(), QZ = br.ReadSingle(), SXY = br.ReadSingle(), SZ = br.ReadSingle(), Lod = br.ReadByte(), Mlo = br.ReadBoolean() };
                    if (!map.TryGetValue(p.Hash, out var l)) map[p.Hash] = l = new List<Placement>(1);
                    l.Add(p);
                }
                return map;
            }
            catch { return null; }
        }

        static void SavePlacements(string file, string stamp, Dictionary<uint, List<Placement>> map)
        {
            if (string.IsNullOrEmpty(file)) return;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
                var tmp = file + ".tmp";
                using (var bw = new BinaryWriter(new BufferedStream(File.Create(tmp), 1 << 20)))
                {
                    var names = new Dictionary<string, int>();
                    foreach (var l in map.Values) foreach (var p in l) if (!names.ContainsKey(p.Ymap)) names[p.Ymap] = names.Count;
                    bw.Write("VFPLACE1"); bw.Write(stamp);
                    bw.Write(names.Count);
                    foreach (var k in names.OrderBy(x => x.Value)) bw.Write(k.Key);
                    bw.Write(map.Values.Sum(l => l.Count));
                    foreach (var l in map.Values) foreach (var p in l)
                    {
                        bw.Write(p.Hash); bw.Write(names[p.Ymap]); bw.Write(p.X); bw.Write(p.Y); bw.Write(p.Z);
                        bw.Write(p.QW); bw.Write(p.QX); bw.Write(p.QY); bw.Write(p.QZ); bw.Write(p.SXY); bw.Write(p.SZ); bw.Write(p.Lod); bw.Write(p.Mlo);
                    }
                }
                File.Move(tmp, file, true);
            }
            catch (Exception ex) { Console.Error.WriteLine("placement cache not saved: " + ex.Message); }
        }

        static JsonObject Locate(Dictionary<string, string> a)
        {
            var game = GameDir(a);
            var name = Req(a, "name").ToLowerInvariant();
            a.TryGetValue("cache", out var cache);
            var map = Placements(game, cache == "true" ? null : cache);
            map.TryGetValue(JenkHash.GenHash(name), out var list);
            var arr = new JsonArray();
            foreach (var p in (list ?? new List<Placement>()).Take(500))
                arr.Add(new JsonObject
                {
                    ["ymap"] = p.Ymap, ["position"] = new JsonArray(p.X, p.Y, p.Z), ["rotation"] = new JsonArray(p.QW, p.QX, p.QY, p.QZ),
                    ["scaleXY"] = p.SXY, ["scaleZ"] = p.SZ, ["lod"] = ((rage__eLodType)p.Lod).ToString(), ["mlo"] = p.Mlo,
                });
            return new JsonObject { ["ok"] = true, ["name"] = name, ["count"] = list?.Count ?? 0, ["placements"] = arr };
        }

        static string B64(float[] f)
        {
            var bytes = new byte[f.Length * 4];
            Buffer.BlockCopy(f, 0, bytes, 0, bytes.Length);
            return System.Convert.ToBase64String(bytes);
        }
    }

    /// Works with both CodeWalker API generations: current master (gen9 flag) and 30 dev46 (no gen9 flag).
    static class CwCompat
    {
        public static void LoadKeys(string game, bool gen9)
        {
            var t = typeof(GTA5Keys);
            var m3 = t.GetMethod("LoadFromPath", new[] { typeof(string), typeof(bool), typeof(string) });
            try
            {
                if (m3 != null) { m3.Invoke(null, new object[] { game, gen9, null }); return; }
                var m2 = t.GetMethod("LoadFromPath", new[] { typeof(string), typeof(string) })
                         ?? throw new MissingMethodException("GTA5Keys.LoadFromPath");
                if (gen9) throw new NotSupportedException("this CodeWalker build does not support GTA V Enhanced");
                m2.Invoke(null, new object[] { game, null });
            }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException ?? ex; }
        }

        public static void InitRpf(RpfManager rm, string game, bool gen9, Action<string> status, Action<string> error)
        {
            var t = typeof(RpfManager);
            var withGen9 = t.GetMethod("Init", new[] { typeof(string), typeof(bool), typeof(Action<string>), typeof(Action<string>), typeof(bool), typeof(bool) });
            try
            {
                if (withGen9 != null) { withGen9.Invoke(rm, new object[] { game, gen9, status, error, false, false }); return; }
                var old = t.GetMethod("Init", new[] { typeof(string), typeof(Action<string>), typeof(Action<string>), typeof(bool), typeof(bool) })
                          ?? throw new MissingMethodException("RpfManager.Init");
                old.Invoke(rm, new object[] { game, status, error, false, false });
            }
            catch (System.Reflection.TargetInvocationException ex) { throw ex.InnerException ?? ex; }
        }
    }

    /// minimal PNG writer (8-bit RGBA, zlib from System.IO.Compression)
    static class Png
    {
        static readonly uint[] Crc = Enumerable.Range(0, 256).Select(n =>
        {
            uint c = (uint)n; for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1; return c;
        }).ToArray();

        static byte[] BE(int v) => new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v };

        static void Chunk(Stream s, string type, byte[] data)
        {
            s.Write(BE(data.Length));
            var td = System.Text.Encoding.ASCII.GetBytes(type).Concat(data).ToArray();
            s.Write(td);
            uint c = 0xFFFFFFFFu; foreach (var b in td) c = Crc[(c ^ b) & 0xFF] ^ (c >> 8);
            s.Write(BE((int)(c ^ 0xFFFFFFFFu)));
        }

        public static void Write(string path, int w, int h, byte[] bgra)
        {
            var raw = new byte[h * (w * 4 + 1)];
            for (int y = 0; y < h; y++)
            {
                int o = y * (w * 4 + 1);
                for (int x = 0; x < w; x++)
                {
                    int i = (y * w + x) * 4, j = o + 1 + x * 4;
                    raw[j] = bgra[i + 2]; raw[j + 1] = bgra[i + 1]; raw[j + 2] = bgra[i]; raw[j + 3] = bgra[i + 3];
                }
            }
            byte[] z;
            using (var ms = new MemoryStream())
            {
                using (var zs = new System.IO.Compression.ZLibStream(ms, System.IO.Compression.CompressionLevel.Optimal, true)) zs.Write(raw);
                z = ms.ToArray();
            }
            var hdr = BE(w).Concat(BE(h)).Concat(new byte[] { 8, 6, 0, 0, 0 }).ToArray();   // 8-bit RGBA
            using var fs = File.Create(path);
            fs.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 });
            Chunk(fs, "IHDR", hdr); Chunk(fs, "IDAT", z); Chunk(fs, "IEND", Array.Empty<byte>());
        }
    }
}
