// vf-gtatex — Vertex Forge helper on top of CodeWalker.Core.
// Every command prints exactly ONE JSON object on stdout; exit code 0 = ok, 1 = error.
// Progress / diagnostics go to stderr.
//
//   vf-gtatex convert --in <file-or-folder> [--out <folder>] [--keep-xml]
//   vf-gtatex check   --game <dir>
//   vf-gtatex index   --game <dir> --out <file.json>
//   vf-gtatex export  --game <dir> --ytd <path inside game> --name <texture> --out <file> [--format dds|png]
//   vf-gtatex export-batch --game <dir> --list <list.json> --outdir <dir> [--format dds|png]
//   vf-gtatex serve   [--game <dir>]          (JSON lines on stdin/stdout: {"id":1,"cmd":"export",...})
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Xml;
using CodeWalker.GameFiles;
using CodeWalker.Utils;

namespace VertexForge.GtaTex
{
    public static class Program
    {
        static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = false };

        public static int Main(string[] args)
        {
            if (args.Length == 0) return Fail("usage: vf-gtatex <convert|check|index|export|export-batch|serve> [options]");
            var cmd = args[0].ToLowerInvariant();
            var opt = ParseArgs(args.Skip(1).ToArray());
            try
            {
                JsonObject result = cmd switch
                {
                    "convert" => Convert(opt),
                    "check" => Check(opt),
                    "index" => Index(opt),
                    "export" => ExportOne(opt),
                    "export-batch" => ExportBatch(opt),
                    "serve" => Serve(opt),
                    "version" => new JsonObject { ["ok"] = true, ["version"] = Version },
                    _ => throw new ArgumentException("unknown command: " + cmd),
                };
                if (result != null) Console.Out.WriteLine(result.ToJsonString(JsonOpts));
                return result == null || (bool?)result["ok"] != false ? 0 : 1;
            }
            catch (Exception ex)
            {
                return Fail(ex.Message, ex.ToString());
            }
        }

        const string Version = "1.0.0";

        static int Fail(string message, string detail = null)
        {
            var o = new JsonObject { ["ok"] = false, ["error"] = message };
            if (detail != null) Console.Error.WriteLine(detail);
            Console.Out.WriteLine(o.ToJsonString(JsonOpts));
            return 1;
        }

        static Dictionary<string, string> ParseArgs(string[] a)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < a.Length; i++)
            {
                if (!a[i].StartsWith("--")) continue;
                var k = a[i].Substring(2);
                if (i + 1 < a.Length && !a[i + 1].StartsWith("--")) d[k] = a[++i]; else d[k] = "true";
            }
            return d;
        }

        static string Need(Dictionary<string, string> o, string k) =>
            o.TryGetValue(k, out var v) && !string.IsNullOrWhiteSpace(v) ? v : throw new ArgumentException($"missing --{k}");

        // ------------------------------------------------------------------ convert
        static readonly string[] XmlSuffixes = { ".ydr.xml", ".ybn.xml", ".ytd.xml", ".ydd.xml", ".yft.xml", ".ytyp.xml", ".ymap.xml", ".ymf.xml", ".ymt.xml", ".pso.xml", ".rbf.xml" };

        static JsonObject Convert(Dictionary<string, string> o)
        {
            var input = Path.GetFullPath(Need(o, "in"));
            var files = Directory.Exists(input)
                ? Directory.EnumerateFiles(input, "*.xml", SearchOption.AllDirectories).Where(IsConvertible).OrderBy(f => f).ToList()
                : new List<string> { input };
            var baseDir = Directory.Exists(input) ? input : Path.GetDirectoryName(input);
            var outDir = o.TryGetValue("out", out var od) ? Path.GetFullPath(od) : baseDir;
            var ok = new JsonArray();
            var failed = new JsonArray();
            foreach (var fpath in files)
            {
                try
                {
                    var fname = Path.GetFileName(fpath);
                    var fnamel = fname.ToLowerInvariant();
                    var mformat = XmlMeta.GetXMLFormat(fnamel, out int trimlength);
                    // CodeWalker convention: textures for foo.ydr.xml live in the folder "foo" next to it
                    var fpathin = fpath.Substring(0, fpath.Length - trimlength);
                    fpathin = Path.Combine(Path.GetDirectoryName(fpathin), Path.GetFileNameWithoutExtension(fpathin));
                    var doc = new XmlDocument();
                    doc.LoadXml(File.ReadAllText(fpath));
                    var data = XmlMeta.GetData(doc, mformat, fpathin);
                    if (data == null || data.Length == 0) throw new InvalidDataException("CodeWalker returned no data (schema not supported or XML invalid)");
                    var rel = Path.GetRelativePath(baseDir, fpath);
                    var outRel = rel.Substring(0, rel.Length - trimlength);
                    var outPath = Path.Combine(outDir, outRel);
                    Directory.CreateDirectory(Path.GetDirectoryName(outPath));
                    File.WriteAllBytes(outPath, data);
                    ok.Add(new JsonObject { ["in"] = fpath, ["out"] = outPath, ["bytes"] = data.Length, ["format"] = mformat.ToString() });
                    Console.Error.WriteLine($"converted {rel} -> {outRel} ({data.Length} bytes)");
                }
                catch (Exception ex)
                {
                    failed.Add(new JsonObject { ["in"] = fpath, ["error"] = ex.Message });
                    Console.Error.WriteLine($"FAILED {fpath}: {ex}");
                }
            }
            return new JsonObject { ["ok"] = failed.Count == 0, ["files"] = ok, ["failed"] = failed, ["count"] = ok.Count };
        }

        static bool IsConvertible(string f)
        {
            var l = f.ToLowerInvariant();
            return XmlSuffixes.Any(s => l.EndsWith(s));
        }

        // ------------------------------------------------------------------ game access
        static RpfManager _rpf;
        static string _rpfGame;

        static bool IsGen9(string game) => File.Exists(Path.Combine(game, "gta5_enhanced.exe")) && !File.Exists(Path.Combine(game, "gta5.exe"));

        static void LoadKeys(string game)
        {
            if (!Directory.Exists(game)) throw new DirectoryNotFoundException("GTA V folder not found: " + game);
            var gen9 = IsGen9(game);
            var exe = Path.Combine(game, gen9 ? "gta5_enhanced.exe" : "gta5.exe");
            if (!File.Exists(exe)) throw new FileNotFoundException("gta5.exe / gta5_enhanced.exe not found in " + game);
            GTA5Keys.LoadFromPath(game, gen9, null);
        }

        static RpfManager Rpf(string game)
        {
            game = Path.GetFullPath(game).TrimEnd('\\', '/');
            if (_rpf != null && string.Equals(_rpfGame, game, StringComparison.OrdinalIgnoreCase)) return _rpf;
            LoadKeys(game);
            var m = new RpfManager();
            m.Init(game, IsGen9(game), s => Console.Error.WriteLine(s), e => Console.Error.WriteLine("rpf error: " + e));
            _rpf = m; _rpfGame = game;
            return m;
        }

        static JsonObject Check(Dictionary<string, string> o)
        {
            var game = Path.GetFullPath(Need(o, "game"));
            LoadKeys(game);
            return new JsonObject { ["ok"] = true, ["version"] = Version, ["keys"] = true, ["gen9"] = IsGen9(game), ["game"] = game };
        }

        static string NormPath(string p) => p.Replace('/', '\\').TrimStart('\\');

        static Texture FindTexture(RpfManager rpf, string ytdPath, string name, out YtdFile ytd)
        {
            ytd = rpf.GetFile<YtdFile>(NormPath(ytdPath));
            if (ytd?.TextureDict == null) throw new FileNotFoundException("ytd not found in game files: " + ytdPath);
            var tex = ytd.TextureDict.Lookup(JenkHash.GenHash(name.ToLowerInvariant()));
            if (tex == null)
                tex = ytd.TextureDict.Textures?.data_items?.FirstOrDefault(t => string.Equals(t?.Name, name, StringComparison.OrdinalIgnoreCase));
            if (tex == null) throw new KeyNotFoundException($"texture '{name}' not found in {ytdPath}");
            return tex;
        }

        static bool FormatHasAlpha(TextureFormat f)
        {
            var s = f.ToString().ToUpperInvariant();
            return !(s.Contains("DXT1") || s.Contains("BC1") || s.Contains("R5G6B5") || s.Contains("L8") || s.Contains("ATI1") || s.Contains("ATI2") || s.Contains("BC4") || s.Contains("BC5"));
        }

        static string ShortFormat(TextureFormat f) => f.ToString().Replace("D3DFMT_", "");

        static JsonObject WriteTexture(Texture tex, string outPath, string format)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(outPath)));
            if (format == "png")
            {
                var bgra = DDSIO.GetPixels(tex, 0);
                File.WriteAllBytes(outPath, Png.EncodeBgra(bgra, tex.Width, tex.Height));
            }
            else
            {
                File.WriteAllBytes(outPath, DDSIO.GetDDSFile(tex));
            }
            return new JsonObject
            {
                ["ok"] = true, ["file"] = Path.GetFullPath(outPath), ["w"] = tex.Width, ["h"] = tex.Height,
                ["fmt"] = ShortFormat(tex.Format), ["mips"] = tex.Levels, ["alpha"] = FormatHasAlpha(tex.Format),
            };
        }

        static JsonObject ExportOne(Dictionary<string, string> o)
        {
            var rpf = Rpf(Need(o, "game"));
            var tex = FindTexture(rpf, Need(o, "ytd"), Need(o, "name"), out _);
            var fmt = o.TryGetValue("format", out var f) ? f.ToLowerInvariant() : "dds";
            return WriteTexture(tex, Need(o, "out"), fmt);
        }

        static JsonObject ExportBatch(Dictionary<string, string> o)
        {
            var rpf = Rpf(Need(o, "game"));
            var outdir = Need(o, "outdir");
            var fmt = o.TryGetValue("format", out var f) ? f.ToLowerInvariant() : "dds";
            var list = JsonNode.Parse(File.ReadAllText(Need(o, "list"))).AsArray();
            var files = new JsonArray();
            var failed = new JsonArray();
            foreach (var item in list)
            {
                var ytd = (string)item["ytd"]; var name = (string)item["name"];
                try
                {
                    var tex = FindTexture(rpf, ytd, name, out _);
                    var r = WriteTexture(tex, Path.Combine(outdir, SafeName(ytd), name + "." + fmt), fmt);
                    r["ytd"] = ytd; r["name"] = name;
                    files.Add(r);
                }
                catch (Exception ex) { failed.Add(new JsonObject { ["ytd"] = ytd, ["name"] = name, ["error"] = ex.Message }); }
            }
            return new JsonObject { ["ok"] = true, ["files"] = files, ["failed"] = failed };
        }

        static string SafeName(string p) => string.Join("_", p.Split(Path.GetInvalidFileNameChars().Concat(new[] { '\\', '/' }).ToArray(), StringSplitOptions.RemoveEmptyEntries));

        static JsonObject Index(Dictionary<string, string> o)
        {
            var rpf = Rpf(Need(o, "game"));
            var outFile = Need(o, "out");
            int ytds = 0, textures = 0, errors = 0;
            using var fs = File.Create(outFile);
            using var w = new Utf8JsonWriter(fs);
            w.WriteStartArray();
            foreach (var file in rpf.AllRpfs)
            {
                if (file.AllEntries == null) continue;
                foreach (var e in file.AllEntries)
                {
                    if (e is not RpfFileEntry fe || !fe.NameLower.EndsWith(".ytd")) continue;
                    try
                    {
                        var ytd = rpf.GetFile<YtdFile>(fe);
                        var items = ytd?.TextureDict?.Textures?.data_items;
                        if (items == null) continue;
                        ytds++;
                        foreach (var t in items)
                        {
                            if (t == null) continue;
                            w.WriteStartObject();
                            w.WriteString("name", t.Name);
                            w.WriteString("ytd", fe.Path);
                            w.WriteNumber("w", t.Width);
                            w.WriteNumber("h", t.Height);
                            w.WriteString("fmt", ShortFormat(t.Format));
                            w.WriteNumber("mips", t.Levels);
                            w.WriteBoolean("alpha", FormatHasAlpha(t.Format));
                            w.WriteEndObject();
                            textures++;
                        }
                    }
                    catch (Exception ex) { errors++; Console.Error.WriteLine($"skip {fe.Path}: {ex.Message}"); }
                    if (ytds % 500 == 0) Console.Error.WriteLine($"indexed {ytds} ytds, {textures} textures");
                }
            }
            w.WriteEndArray();
            return new JsonObject { ["ok"] = true, ["file"] = Path.GetFullPath(outFile), ["ytds"] = ytds, ["textures"] = textures, ["errors"] = errors };
        }

        // ------------------------------------------------------------------ serve (keeps the game index loaded)
        static JsonObject Serve(Dictionary<string, string> o)
        {
            string game = o.TryGetValue("game", out var g) ? g : null;
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                JsonNode req = null;
                JsonObject res;
                try
                {
                    req = JsonNode.Parse(line);
                    var cmd = (string)req["cmd"];
                    var args = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var kv in req.AsObject()) if (kv.Key != "cmd" && kv.Key != "id" && kv.Value != null) args[kv.Key] = kv.Value is JsonValue v ? v.ToString() : kv.Value.ToJsonString();
                    if (!args.ContainsKey("game") && game != null) args["game"] = game;
                    res = cmd switch
                    {
                        "convert" => Convert(args),
                        "check" => Check(args),
                        "export" => ExportOne(args),
                        "export-batch" => ExportBatch(args),
                        "quit" => null,
                        _ => throw new ArgumentException("unknown command: " + cmd),
                    };
                    if (res == null) break;
                }
                catch (Exception ex) { res = new JsonObject { ["ok"] = false, ["error"] = ex.Message }; }
                res["id"] = req?["id"]?.DeepClone();
                Console.Out.WriteLine(res.ToJsonString(JsonOpts));
                Console.Out.Flush();
            }
            return null;
        }
    }

    /// Minimal PNG encoder (RGBA8, no filtering) — avoids System.Drawing.
    static class Png
    {
        public static byte[] EncodeBgra(byte[] bgra, int w, int h)
        {
            var raw = new byte[(w * 4 + 1) * h];
            for (int y = 0; y < h; y++)
            {
                int ro = y * (w * 4 + 1), so = y * w * 4;
                raw[ro] = 0;
                for (int x = 0; x < w; x++)
                {
                    int s = so + x * 4, d = ro + 1 + x * 4;
                    raw[d] = bgra[s + 2]; raw[d + 1] = bgra[s + 1]; raw[d + 2] = bgra[s]; raw[d + 3] = bgra[s + 3];
                }
            }
            using var ms = new MemoryStream();
            ms.Write(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A });
            var ihdr = new byte[13];
            BE(ihdr, 0, w); BE(ihdr, 4, h); ihdr[8] = 8; ihdr[9] = 6;
            Chunk(ms, "IHDR", ihdr);
            using (var z = new MemoryStream())
            {
                using (var zs = new ZLibStream(z, CompressionLevel.Fastest, true)) zs.Write(raw);
                Chunk(ms, "IDAT", z.ToArray());
            }
            Chunk(ms, "IEND", Array.Empty<byte>());
            return ms.ToArray();
        }

        static void BE(byte[] b, int o, int v) { b[o] = (byte)(v >> 24); b[o + 1] = (byte)(v >> 16); b[o + 2] = (byte)(v >> 8); b[o + 3] = (byte)v; }

        static void Chunk(Stream s, string type, byte[] data)
        {
            var len = new byte[4]; BE(len, 0, data.Length); s.Write(len);
            var td = new byte[4 + data.Length];
            for (int i = 0; i < 4; i++) td[i] = (byte)type[i];
            Buffer.BlockCopy(data, 0, td, 4, data.Length);
            s.Write(td);
            var crc = new byte[4]; BE(crc, 0, (int)Crc32(td)); s.Write(crc);
        }

        static uint[] _table;
        static uint Crc32(byte[] d)
        {
            if (_table == null)
            {
                _table = new uint[256];
                for (uint n = 0; n < 256; n++) { uint c = n; for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1; _table[n] = c; }
            }
            uint crc = 0xFFFFFFFFu;
            foreach (var b in d) crc = _table[(crc ^ b) & 0xFF] ^ (crc >> 8);
            return crc ^ 0xFFFFFFFFu;
        }
    }
}
