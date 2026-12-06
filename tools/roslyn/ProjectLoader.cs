// 讀取方案與專案檔（.sln、.slnx、.vbproj、.csproj），建立 Roslyn 的工作區
// 不使用 MSBuild 評估：自行解析 XML，常見寫法都能處理，速度快、也不需要安裝 Visual Studio。
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Host;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.VisualBasic;
using VB = Microsoft.CodeAnalysis.VisualBasic;
using CS = Microsoft.CodeAnalysis.CSharp;

namespace FvsRoslyn;

public sealed class ProjectSpec
{
    public string Path;
    public string Dir;
    public string Name;
    public string Language; // LanguageNames.VisualBasic / CSharp
    public string AssemblyName;
    public string RootNamespace = "";
    public string OutputType = "Library";
    public bool SdkStyle;
    public string Sdk = "";
    public string Tfm = "";
    public bool NetFramework;
    public string FrameworkVersion = ""; // v4.8
    public List<string> Sources = new();
    public List<string> References = new(); // dll 路徑
    public List<string> ReferenceNames = new(); // 架構組件名稱（.NET Framework）
    public List<string> ProjectRefs = new();
    public List<string> Imports = new();
    public Dictionary<string, string> Props = new(StringComparer.OrdinalIgnoreCase);
    public bool ApproximateRefs;
    public string RefsNote = "";
    public bool Misc;
}

public static class ProjectLoader
{
    static readonly string[] SkipDirs = { "bin", "obj", ".git", ".vs", "node_modules", "packages", ".idea" };
    static readonly bool IsWin = RuntimeInformation.IsOSPlatform(OSPlatform.Windows);
    static readonly StringComparison PathCmp = IsWin || RuntimeInformation.IsOSPlatform(OSPlatform.OSX) ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
    public static StringComparer PathComparer => PathCmp == StringComparison.OrdinalIgnoreCase ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;

    // ------------------------------------------------------------------ 找專案

    /// <summary>資料夾裡的專案檔：先看方案檔，沒有就直接找專案檔</summary>
    public static List<string> FindProjects(string root, out string solution)
    {
        solution = null;
        var slns = SafeFiles(root, "*.sln").Concat(SafeFiles(root, "*.slnx")).ToList();
        if (slns.Count == 0)
            foreach (var d in SafeDirs(root).Where(d => !Skip(d)))
                slns.AddRange(SafeFiles(d, "*.sln").Concat(SafeFiles(d, "*.slnx")));
        var result = new List<string>();
        if (slns.Count > 0)
        {
            // 專案數最多的方案
            List<string> best = null;
            foreach (var s in slns)
            {
                var list = ReadSolution(s);
                if (best == null || list.Count > best.Count) { best = list; solution = s; }
            }
            result.AddRange(best);
        }
        // 方案裡沒有、但資料夾中存在的專案也一起載入（最多 3 層）
        foreach (var p in FindProjectFiles(root, 0))
            if (!result.Contains(p, PathComparer)) result.Add(p);
        return result;
    }

    static IEnumerable<string> FindProjectFiles(string dir, int depth)
    {
        foreach (var f in SafeFiles(dir, "*.*proj"))
            if (f.EndsWith(".vbproj", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)) yield return f;
        if (depth >= 3) yield break;
        foreach (var d in SafeDirs(dir))
        {
            if (Skip(d)) continue;
            foreach (var f in FindProjectFiles(d, depth + 1)) yield return f;
        }
    }

    public static List<string> ReadSolution(string sln)
    {
        var dir = System.IO.Path.GetDirectoryName(sln);
        var list = new List<string>();
        try
        {
            if (sln.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase))
            {
                foreach (var e in XDocument.Load(sln).Descendants().Where(e => e.Name.LocalName == "Project"))
                {
                    var p = (string)e.Attribute("Path");
                    if (p != null) AddProj(list, dir, p);
                }
            }
            else
            {
                var re = new Regex("^Project\\(\"\\{[^}]+\\}\"\\)\\s*=\\s*\"[^\"]*\"\\s*,\\s*\"([^\"]+)\"", RegexOptions.Multiline);
                foreach (Match m in re.Matches(File.ReadAllText(sln))) AddProj(list, dir, m.Groups[1].Value);
            }
        }
        catch (Exception e) { JsonRpc.Log($"無法讀取方案 {sln}：{e.Message}"); }
        return list;
    }

    static void AddProj(List<string> list, string dir, string rel)
    {
        if (!rel.EndsWith(".vbproj", StringComparison.OrdinalIgnoreCase) && !rel.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)) return;
        var full = FullPath(dir, rel);
        if (File.Exists(full) && !list.Contains(full, PathComparer)) list.Add(full);
    }

    // ------------------------------------------------------------------ 讀專案檔

    public static ProjectSpec ReadProject(string file)
    {
        var spec = new ProjectSpec { Path = file, Dir = System.IO.Path.GetDirectoryName(file), Name = System.IO.Path.GetFileNameWithoutExtension(file) };
        spec.Language = file.EndsWith(".vbproj", StringComparison.OrdinalIgnoreCase) ? LanguageNames.VisualBasic : LanguageNames.CSharp;
        var doc = XDocument.Load(file);
        var root = doc.Root;
        spec.Sdk = (string)root.Attribute("Sdk") ?? root.Elements().Where(e => e.Name.LocalName == "Sdk").Select(e => (string)e.Attribute("Name")).FirstOrDefault() ?? "";
        spec.SdkStyle = spec.Sdk.Length > 0;
        var props = spec.Props;
        props["MSBuildProjectDirectory"] = spec.Dir;
        props["MSBuildProjectName"] = spec.Name;
        props["MSBuildThisFileDirectory"] = spec.Dir + System.IO.Path.DirectorySeparatorChar;
        props["Configuration"] = "Debug";
        props["Platform"] = "AnyCPU";

        // Directory.Build.props（往上找）
        foreach (var dbp in FindUp(spec.Dir, "Directory.Build.props")) ReadProps(XDocument.Load(dbp).Root, props);
        ReadProps(root, props);

        string P(string k, string d = "") => props.TryGetValue(k, out var v) && v.Length > 0 ? v : d;
        spec.AssemblyName = P("AssemblyName", spec.Name);
        spec.RootNamespace = P("RootNamespace", spec.SdkStyle ? spec.Name : "");
        spec.OutputType = P("OutputType", "Library");
        spec.Tfm = P("TargetFramework", P("TargetFrameworks").Split(';', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "");
        var tfv = P("TargetFrameworkVersion");
        if (!spec.SdkStyle)
        {
            spec.NetFramework = true;
            spec.FrameworkVersion = tfv.Length > 0 ? tfv : "v4.8";
        }
        else if (Regex.IsMatch(spec.Tfm, @"^net(4\d+|35|20)$"))
        {
            spec.NetFramework = true;
            var digits = spec.Tfm[3..];
            spec.FrameworkVersion = "v" + string.Join(".", digits.ToCharArray());
        }

        // 項目
        var compileInclude = new List<string>();
        var compileRemove = new List<string>();
        foreach (var group in root.Elements().Where(e => e.Name.LocalName == "ItemGroup" && CondOk(e, props)))
        {
            foreach (var item in group.Elements())
            {
                if (!CondOk(item, props)) continue;
                var name = item.Name.LocalName;
                var inc = Expand((string)item.Attribute("Include") ?? "", props);
                var rem = Expand((string)item.Attribute("Remove") ?? "", props);
                switch (name)
                {
                    case "Compile":
                        if (inc.Length > 0) compileInclude.AddRange(Split(inc));
                        if (rem.Length > 0) compileRemove.AddRange(Split(rem));
                        break;
                    case "Reference":
                        {
                            var hint = item.Elements().FirstOrDefault(e => e.Name.LocalName == "HintPath")?.Value;
                            if (!string.IsNullOrWhiteSpace(hint))
                            {
                                var full = FullPath(spec.Dir, Expand(hint.Trim(), props));
                                if (File.Exists(full)) { spec.References.Add(full); break; }
                            }
                            var asm = inc.Split(',')[0].Trim();
                            if (asm.Length > 0) spec.ReferenceNames.Add(asm);
                            break;
                        }
                    case "ProjectReference":
                        foreach (var r in Split(inc)) spec.ProjectRefs.Add(FullPath(spec.Dir, r));
                        break;
                    case "Import":
                        if (inc.Length > 0) spec.Imports.Add(inc);
                        if (rem.Length > 0) spec.Imports.RemoveAll(x => x.Equals(rem, StringComparison.OrdinalIgnoreCase));
                        break;
                    case "Using":
                        if (inc.Length > 0 && spec.Language == LanguageNames.CSharp)
                        {
                            var alias = (string)item.Attribute("Alias");
                            var stat = string.Equals((string)item.Attribute("Static"), "true", StringComparison.OrdinalIgnoreCase);
                            spec.Imports.Add(alias != null ? $"{alias} = global::{inc}" : stat ? $"static global::{inc}" : $"global::{inc}");
                        }
                        if (rem.Length > 0) spec.Imports.RemoveAll(x => x.EndsWith(rem, StringComparison.OrdinalIgnoreCase));
                        break;
                    case "FrameworkReference":
                        spec.Props["FrameworkReference_" + inc] = "true";
                        break;
                }
            }
        }

        // 原始檔
        var ext = spec.Language == LanguageNames.VisualBasic ? ".vb" : ".cs";
        var sources = new List<string>();
        bool defaultItems = spec.SdkStyle && !string.Equals(P("EnableDefaultCompileItems", "true"), "false", StringComparison.OrdinalIgnoreCase)
                            && !string.Equals(P("EnableDefaultItems", "true"), "false", StringComparison.OrdinalIgnoreCase);
        if (defaultItems) sources.AddRange(Walk(spec.Dir, ext, 0));
        foreach (var inc in compileInclude) sources.AddRange(Glob(spec.Dir, inc));
        var removeSet = new HashSet<string>(compileRemove.SelectMany(r => Glob(spec.Dir, r)), PathComparer);
        spec.Sources = sources.Where(s => s.EndsWith(ext, StringComparison.OrdinalIgnoreCase) && !removeSet.Contains(s)).Distinct(PathComparer).ToList();

        // VB 預設的 Imports（SDK 樣式專案由 SDK 加入）
        if (spec.Language == LanguageNames.VisualBasic && spec.SdkStyle && spec.Imports.Count == 0)
            spec.Imports.AddRange(new[] { "Microsoft.VisualBasic", "System", "System.Collections", "System.Collections.Generic", "System.Data", "System.Diagnostics", "System.Linq", "System.Xml.Linq", "System.Threading.Tasks" });
        if (spec.Language == LanguageNames.CSharp && (string.Equals(P("ImplicitUsings"), "enable", StringComparison.OrdinalIgnoreCase) || string.Equals(P("ImplicitUsings"), "true", StringComparison.OrdinalIgnoreCase)))
        {
            var implicitUsings = new List<string> { "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks" };
            if (spec.Sdk.Contains("Web", StringComparison.OrdinalIgnoreCase))
                implicitUsings.AddRange(new[] { "System.Net.Http.Json", "Microsoft.AspNetCore.Builder", "Microsoft.AspNetCore.Hosting", "Microsoft.AspNetCore.Http", "Microsoft.AspNetCore.Routing", "Microsoft.Extensions.Configuration", "Microsoft.Extensions.DependencyInjection", "Microsoft.Extensions.Hosting", "Microsoft.Extensions.Logging" });
            if (string.Equals(P("UseWindowsForms"), "true", StringComparison.OrdinalIgnoreCase)) implicitUsings.AddRange(new[] { "System.Drawing", "System.Windows.Forms" });
            spec.Imports.InsertRange(0, implicitUsings.Select(u => "global::" + u));
        }

        ResolveReferences(spec);
        return spec;
    }

    static IEnumerable<string> FindUp(string dir, string name)
    {
        var found = new List<string>();
        var d = new DirectoryInfo(dir);
        while (d != null)
        {
            var f = System.IO.Path.Combine(d.FullName, name);
            if (File.Exists(f)) { found.Add(f); break; }
            d = d.Parent;
        }
        return found;
    }

    static void ReadProps(XElement root, Dictionary<string, string> props)
    {
        foreach (var g in root.Elements().Where(e => e.Name.LocalName == "PropertyGroup" && CondOk(e, props)))
            foreach (var p in g.Elements())
                if (CondOk(p, props)) props[p.Name.LocalName] = Expand(p.Value.Trim(), props);
    }

    /// <summary>簡化的條件判斷：以 Debug 組態為準，其他條件視為成立</summary>
    static bool CondOk(XElement e, Dictionary<string, string> props)
    {
        var c = (string)e.Attribute("Condition");
        if (string.IsNullOrWhiteSpace(c)) return true;
        var x = Expand(c, props);
        var m = Regex.Match(x, @"^\s*'([^']*)'\s*(==|!=)\s*'([^']*)'\s*$");
        if (m.Success)
        {
            var eq = string.Equals(m.Groups[1].Value.Trim(), m.Groups[3].Value.Trim(), StringComparison.OrdinalIgnoreCase);
            return m.Groups[2].Value == "==" ? eq : !eq;
        }
        if (x.Contains("Release", StringComparison.OrdinalIgnoreCase) && !x.Contains("Debug", StringComparison.OrdinalIgnoreCase)) return false;
        return true;
    }

    static string Expand(string s, Dictionary<string, string> props) =>
        Regex.Replace(s ?? "", @"\$\(([A-Za-z0-9_.]+)\)", m => props.TryGetValue(m.Groups[1].Value, out var v) ? v : "");

    static IEnumerable<string> Split(string s) => s.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    static string FullPath(string dir, string rel)
    {
        var r = rel.Replace('\\', System.IO.Path.DirectorySeparatorChar).Replace('/', System.IO.Path.DirectorySeparatorChar);
        return System.IO.Path.GetFullPath(System.IO.Path.IsPathRooted(r) ? r : System.IO.Path.Combine(dir, r));
    }

    static bool Skip(string dir)
    {
        var name = System.IO.Path.GetFileName(dir);
        return name.StartsWith('.') || SkipDirs.Contains(name, StringComparer.OrdinalIgnoreCase);
    }

    static IEnumerable<string> SafeFiles(string dir, string pattern)
    {
        try { return Directory.GetFiles(dir, pattern); } catch { return Array.Empty<string>(); }
    }

    static IEnumerable<string> SafeDirs(string dir)
    {
        try { return Directory.GetDirectories(dir); } catch { return Array.Empty<string>(); }
    }

    static IEnumerable<string> Walk(string dir, string ext, int depth)
    {
        foreach (var f in SafeFiles(dir, "*" + ext)) yield return f;
        if (depth > 12) yield break;
        foreach (var d in SafeDirs(dir))
        {
            var n = System.IO.Path.GetFileName(d);
            if (n is "bin" or "obj" or "node_modules" || n.StartsWith('.')) continue;
            foreach (var f in Walk(d, ext, depth + 1)) yield return f;
        }
    }

    /// <summary>支援 *、**、? 的路徑樣式</summary>
    static IEnumerable<string> Glob(string dir, string pattern)
    {
        var full = FullPath(dir, pattern);
        if (!pattern.Contains('*') && !pattern.Contains('?')) return File.Exists(full) ? new[] { full } : Array.Empty<string>();
        // 找出沒有萬用字元的起點
        var sep = System.IO.Path.DirectorySeparatorChar;
        var parts = full.Split(sep);
        int i = 0;
        while (i < parts.Length && !parts[i].Contains('*') && !parts[i].Contains('?')) i++;
        var baseDir = string.Join(sep, parts.Take(i));
        if (baseDir.Length == 0) baseDir = sep.ToString();
        if (!Directory.Exists(baseDir)) return Array.Empty<string>();
        var rest = string.Join("/", parts.Skip(i));
        var rx = "^" + Regex.Escape(rest).Replace(@"\*\*/", "(.*/)?").Replace(@"\*\*", ".*").Replace(@"\*", "[^/]*").Replace(@"\?", "[^/]") + "$";
        var re = new Regex(rx, IsWin || RuntimeInformation.IsOSPlatform(OSPlatform.OSX) ? RegexOptions.IgnoreCase : RegexOptions.None);
        var list = new List<string>();
        try
        {
            foreach (var f in Directory.EnumerateFiles(baseDir, "*", new EnumerationOptions { RecurseSubdirectories = rest.Contains('/') || rest.Contains("**"), IgnoreInaccessible = true }))
            {
                var rel = System.IO.Path.GetRelativePath(baseDir, f).Replace(sep, '/');
                if (rel.Split('/').Any(seg => seg is "bin" or "obj")) continue;
                if (re.IsMatch(rel)) list.Add(f);
            }
        }
        catch { }
        return list;
    }

    // ------------------------------------------------------------------ 參考組件

    static string dotnetRoot;
    public static string DotnetRoot
    {
        get
        {
            if (dotnetRoot != null) return dotnetRoot;
            // .../shared/Microsoft.NETCore.App/8.0.x/
            var rt = RuntimeEnvironment.GetRuntimeDirectory().TrimEnd(System.IO.Path.DirectorySeparatorChar);
            var d = Directory.GetParent(rt)?.Parent?.Parent;
            dotnetRoot = d?.FullName ?? "";
            return dotnetRoot;
        }
    }

    static Version ParseVer(string s)
    {
        var m = Regex.Match(s, @"^(\d+)\.(\d+)\.(\d+)");
        return m.Success ? new Version(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), int.Parse(m.Groups[3].Value)) : new Version(0, 0);
    }

    /// <summary>packs/&lt;pack&gt;/&lt;版本&gt;/ref/netX.Y：優先相同主版本，否則最新</summary>
    public static string FindRefPack(string pack, int major)
    {
        var dir = System.IO.Path.Combine(DotnetRoot, "packs", pack);
        if (!Directory.Exists(dir)) return null;
        var versions = Directory.GetDirectories(dir).Select(d => (dir: d, v: ParseVer(System.IO.Path.GetFileName(d)))).Where(x => !System.IO.Path.GetFileName(x.dir).Contains('-')).OrderByDescending(x => x.v).ToList();
        if (versions.Count == 0) versions = Directory.GetDirectories(dir).Select(d => (dir: d, v: ParseVer(System.IO.Path.GetFileName(d)))).OrderByDescending(x => x.v).ToList();
        var pick = versions.FirstOrDefault(x => x.v.Major == major);
        if (pick.dir == null) pick = versions.FirstOrDefault();
        if (pick.dir == null) return null;
        var refDir = System.IO.Path.Combine(pick.dir, "ref");
        if (!Directory.Exists(refDir)) return null;
        return Directory.GetDirectories(refDir).OrderByDescending(d => d).FirstOrDefault();
    }

    static List<string> RuntimeAssemblies()
    {
        var dir = RuntimeEnvironment.GetRuntimeDirectory();
        return Directory.GetFiles(dir, "*.dll").Where(f =>
        {
            var n = System.IO.Path.GetFileName(f);
            return (n.StartsWith("System.") || n.StartsWith("Microsoft.VisualBasic") || n == "mscorlib.dll" || n == "netstandard.dll" || n == "Microsoft.Win32.Primitives.dll") && !n.Contains(".Native");
        }).ToList();
    }

    static string FindNetFrameworkDir(string version, out string note)
    {
        note = "";
        var v = version.TrimStart('v');
        var candidates = new List<string>();
        if (IsWin)
        {
            var pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            var basePath = System.IO.Path.Combine(pf, "Reference Assemblies", "Microsoft", "Framework", ".NETFramework");
            candidates.Add(System.IO.Path.Combine(basePath, "v" + v));
            if (Directory.Exists(basePath)) candidates.AddRange(Directory.GetDirectories(basePath, "v4.*").OrderByDescending(d => d));
        }
        // NuGet 的參考組件套件（建置語言服務時會下載 net48）
        var nuget = Environment.GetEnvironmentVariable("NUGET_PACKAGES") ?? System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
        foreach (var id in new[] { "net" + v.Replace(".", ""), "net48", "net481", "net472", "net462" })
        {
            var pkg = System.IO.Path.Combine(nuget, "microsoft.netframework.referenceassemblies." + id);
            if (!Directory.Exists(pkg)) continue;
            foreach (var verDir in Directory.GetDirectories(pkg).OrderByDescending(d => d))
            {
                var fw = System.IO.Path.Combine(verDir, "build", ".NETFramework");
                if (Directory.Exists(fw)) candidates.AddRange(Directory.GetDirectories(fw, "v4*").OrderByDescending(d => d));
            }
        }
        // Mono
        foreach (var mono in new[] { "/Library/Frameworks/Mono.framework/Versions/Current/lib/mono", "/usr/lib/mono", "/usr/local/lib/mono" })
        {
            candidates.Add(System.IO.Path.Combine(mono, v + "-api"));
            candidates.Add(System.IO.Path.Combine(mono, "4.8-api"));
            candidates.Add(System.IO.Path.Combine(mono, "4.7.2-api"));
        }
        foreach (var c in candidates)
            if (File.Exists(System.IO.Path.Combine(c, "mscorlib.dll"))) return c;
        note = ".NET Framework 參考組件找不到，改用 .NET 的組件（WinForms 等型別可能無法辨識，只顯示語法錯誤）";
        return null;
    }

    static void ResolveReferences(ProjectSpec spec)
    {
        var refs = new List<string>();
        bool vb = spec.Language == LanguageNames.VisualBasic;
        if (spec.NetFramework)
        {
            var fx = FindNetFrameworkDir(spec.FrameworkVersion, out var note);
            if (fx != null)
            {
                var names = new List<string> { "mscorlib", "System", "System.Core" };
                if (vb) names.Add("Microsoft.VisualBasic");
                names.AddRange(spec.ReferenceNames);
                foreach (var n in names.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    var f = System.IO.Path.Combine(fx, n + ".dll");
                    if (File.Exists(f)) refs.Add(f);
                }
                var facades = System.IO.Path.Combine(fx, "Facades");
                if (Directory.Exists(facades)) refs.AddRange(Directory.GetFiles(facades, "*.dll"));
                spec.RefsNote = fx;
            }
            else
            {
                spec.ApproximateRefs = true;
                spec.RefsNote = note;
                var pack = FindRefPack("Microsoft.NETCore.App.Ref", Environment.Version.Major);
                refs.AddRange(pack != null ? Directory.GetFiles(pack, "*.dll") : RuntimeAssemblies());
            }
        }
        else
        {
            int major = 0;
            var m = Regex.Match(spec.Tfm, @"^net(?:coreapp)?(\d+)\.");
            if (m.Success) major = int.Parse(m.Groups[1].Value);
            if (spec.Tfm.StartsWith("netstandard"))
            {
                var ns = FindRefPack("NETStandard.Library.Ref", 2);
                if (ns != null) refs.AddRange(Directory.GetFiles(ns, "*.dll"));
            }
            if (refs.Count == 0)
            {
                var pack = FindRefPack("Microsoft.NETCore.App.Ref", major == 0 ? Environment.Version.Major : major);
                refs.AddRange(pack != null ? Directory.GetFiles(pack, "*.dll") : RuntimeAssemblies());
            }
            bool winForms = string.Equals(spec.Props.GetValueOrDefault("UseWindowsForms"), "true", StringComparison.OrdinalIgnoreCase);
            bool wpf = string.Equals(spec.Props.GetValueOrDefault("UseWPF"), "true", StringComparison.OrdinalIgnoreCase);
            if (winForms || wpf || spec.Props.ContainsKey("FrameworkReference_Microsoft.WindowsDesktop.App"))
            {
                var wd = FindRefPack("Microsoft.WindowsDesktop.App.Ref", major);
                if (wd != null) refs.AddRange(Directory.GetFiles(wd, "*.dll"));
                else
                {
                    spec.ApproximateRefs = true;
                    spec.RefsNote = "這台電腦沒有 Windows Desktop（WinForms／WPF）參考組件，相關型別無法辨識，只顯示語法錯誤";
                }
            }
            if (spec.Sdk.Contains("Web", StringComparison.OrdinalIgnoreCase) || spec.Props.ContainsKey("FrameworkReference_Microsoft.AspNetCore.App"))
            {
                var asp = FindRefPack("Microsoft.AspNetCore.App.Ref", major);
                if (asp != null) refs.AddRange(Directory.GetFiles(asp, "*.dll"));
            }
        }
        // NuGet 套件（還原過才有 obj/project.assets.json）
        refs.AddRange(AssetsReferences(spec));
        refs.AddRange(spec.References);
        spec.References = refs.Where(r => r.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)).Distinct(PathComparer).ToList();
    }

    static IEnumerable<string> AssetsReferences(ProjectSpec spec)
    {
        var objDir = spec.Props.TryGetValue("BaseIntermediateOutputPath", out var bi) && bi.Length > 0 ? FullPath(spec.Dir, bi) : System.IO.Path.Combine(spec.Dir, "obj");
        var assets = System.IO.Path.Combine(objDir, "project.assets.json");
        var list = new List<string>();
        if (!File.Exists(assets)) return list;
        try
        {
            var j = JsonNode.Parse(File.ReadAllText(assets));
            var folders = j["packageFolders"]?.AsObject().Select(kv => kv.Key).ToList() ?? new List<string>();
            var libs = j["libraries"]?.AsObject();
            var targets = j["targets"]?.AsObject();
            if (targets == null || libs == null) return list;
            var target = targets.FirstOrDefault(t => !t.Key.Contains('/')).Value?.AsObject();
            if (target == null) return list;
            foreach (var (key, val) in target)
            {
                if ((string)val?["type"] != "package") continue;
                var compile = val["compile"]?.AsObject();
                if (compile == null) continue;
                var libPath = (string)libs[key]?["path"];
                if (libPath == null) continue;
                foreach (var (rel, _) in compile)
                {
                    if (rel.EndsWith("_._")) continue;
                    foreach (var folder in folders)
                    {
                        var f = System.IO.Path.Combine(folder, libPath, rel.Replace('/', System.IO.Path.DirectorySeparatorChar));
                        if (File.Exists(f)) { list.Add(f); break; }
                    }
                }
            }
        }
        catch (Exception e) { JsonRpc.Log($"無法讀取 {assets}：{e.Message}"); }
        return list;
    }

    // ------------------------------------------------------------------ 建立工作區

    static readonly Dictionary<string, MetadataReference> refCache = new(StringComparer.OrdinalIgnoreCase);

    public static MetadataReference MetaRef(string path)
    {
        lock (refCache)
        {
            if (refCache.TryGetValue(path, out var r)) return r;
            var xml = System.IO.Path.ChangeExtension(path, ".xml");
            DocumentationProvider docs = File.Exists(xml) ? XmlDocumentationProvider.CreateFromFile(xml) : null;
            r = MetadataReference.CreateFromFile(path, documentation: docs);
            refCache[path] = r;
            return r;
        }
    }

    public static (CompilationOptions, ParseOptions) Options(ProjectSpec spec)
    {
        var kind = spec.OutputType.ToLowerInvariant() switch
        {
            "exe" => OutputKind.ConsoleApplication,
            "winexe" => OutputKind.WindowsApplication,
            _ => OutputKind.DynamicallyLinkedLibrary,
        };
        var props = spec.Props;
        var defines = (props.GetValueOrDefault("DefineConstants") ?? "").Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        if (spec.Language == LanguageNames.VisualBasic)
        {
            var symbols = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase)
            {
                ["CONFIG"] = "Debug",
                ["DEBUG"] = true,
                ["TRACE"] = true,
                ["PLATFORM"] = "AnyCPU",
                ["TARGET"] = kind == OutputKind.ConsoleApplication ? "exe" : kind == OutputKind.WindowsApplication ? "winexe" : "library",
            };
            var myType = props.GetValueOrDefault("MyType");
            if (string.IsNullOrEmpty(myType))
                myType = spec.SdkStyle ? (string.Equals(props.GetValueOrDefault("UseWindowsForms"), "true", StringComparison.OrdinalIgnoreCase) ? "WindowsForms" : "Empty")
                    : kind == OutputKind.WindowsApplication ? "WindowsForms" : kind == OutputKind.ConsoleApplication ? "Console" : "Windows";
            symbols["_MyType"] = myType;
            foreach (var d in defines)
            {
                var kv = d.Split('=', 2);
                var name = kv[0].Trim();
                if (name.Length == 0) continue;
                object val = true;
                if (kv.Length == 2)
                {
                    var v = kv[1].Trim();
                    if (v.StartsWith('"')) val = v.Trim('"');
                    else if (int.TryParse(v, out var iv)) val = iv != 0;
                    else if (bool.TryParse(v, out var bv)) val = bv;
                    else val = v;
                }
                symbols[name] = val;
            }
            var po = new VisualBasicParseOptions(VB.LanguageVersion.Latest, preprocessorSymbols: symbols.Select(kv => new KeyValuePair<string, object>(kv.Key, kv.Value)));
            bool On(string key, bool dflt)
            {
                var v = props.GetValueOrDefault(key);
                if (string.IsNullOrEmpty(v)) return dflt;
                return v.Equals("On", StringComparison.OrdinalIgnoreCase) || v.Equals("true", StringComparison.OrdinalIgnoreCase);
            }
            var strict = props.GetValueOrDefault("OptionStrict") ?? "";
            var co = new VisualBasicCompilationOptions(kind,
                rootNamespace: spec.RootNamespace ?? "",
                globalImports: spec.Imports.Select(i => GlobalImport.Parse(i)),
                optionStrict: strict.Equals("On", StringComparison.OrdinalIgnoreCase) ? OptionStrict.On : strict.Equals("Custom", StringComparison.OrdinalIgnoreCase) ? OptionStrict.Custom : OptionStrict.Off,
                optionInfer: On("OptionInfer", true),
                optionExplicit: On("OptionExplicit", true),
                optionCompareText: string.Equals(props.GetValueOrDefault("OptionCompare"), "Text", StringComparison.OrdinalIgnoreCase),
                parseOptions: po);
            return (co, po);
        }
        else
        {
            var syms = new List<string> { "DEBUG", "TRACE" };
            syms.AddRange(defines.Where(d => !d.Contains('=')));
            if (!spec.NetFramework && spec.Tfm.StartsWith("net")) { syms.Add("NET"); syms.Add("NETCOREAPP"); }
            if (spec.NetFramework) syms.Add("NETFRAMEWORK");
            var lv = CS.LanguageVersion.Latest;
            if (props.TryGetValue("LangVersion", out var lvs) && CS.LanguageVersionFacts.TryParse(lvs, out var parsed)) lv = parsed;
            var po = new CSharpParseOptions(lv, preprocessorSymbols: syms.Distinct());
            var nullable = (props.GetValueOrDefault("Nullable") ?? "").ToLowerInvariant() switch
            {
                "enable" => NullableContextOptions.Enable,
                "warnings" => NullableContextOptions.Warnings,
                "annotations" => NullableContextOptions.Annotations,
                _ => NullableContextOptions.Disable,
            };
            var co = new CSharpCompilationOptions(kind,
                allowUnsafe: string.Equals(props.GetValueOrDefault("AllowUnsafeBlocks"), "true", StringComparison.OrdinalIgnoreCase),
                nullableContextOptions: nullable,
                usings: Array.Empty<string>());
            return (co, po);
        }
    }

    public static Encoding FallbackEncoding = Encoding.UTF8;

    /// <summary>建立工作區（openTexts：已開啟、可能尚未存檔的文件內容）</summary>
    public static (AdhocWorkspace ws, List<ProjectSpec> specs) Build(List<ProjectSpec> specs, HostServices host)
    {
        var ws = new AdhocWorkspace(host);
        var ids = new Dictionary<string, ProjectId>(PathComparer);
        foreach (var s in specs) ids[s.Path] = ProjectId.CreateNewId(s.Name);
        var infos = new List<ProjectInfo>();
        foreach (var s in specs)
        {
            var pid = ids[s.Path];
            var (co, po) = Options(s);
            var docs = new List<DocumentInfo>();
            foreach (var src in s.Sources)
            {
                var rel = System.IO.Path.GetRelativePath(s.Dir, src);
                var folders = rel.StartsWith("..") ? Array.Empty<string>() : System.IO.Path.GetDirectoryName(rel)?.Split(System.IO.Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries) ?? Array.Empty<string>();
                docs.Add(DocumentInfo.Create(DocumentId.CreateNewId(pid, src), System.IO.Path.GetFileName(src), folders, SourceCodeKind.Regular,
                    new SmartTextLoader(src), src));
            }
            // C# 的全域 using（ImplicitUsings、Using 項目）
            if (s.Language == LanguageNames.CSharp && s.Imports.Count > 0)
            {
                var text = string.Join("\n", s.Imports.Select(i => $"global using {i};")) + "\n";
                var gen = System.IO.Path.Combine(s.Dir, "obj", s.Name + ".FvsGlobalUsings.g.cs");
                docs.Add(DocumentInfo.Create(DocumentId.CreateNewId(pid), System.IO.Path.GetFileName(gen), null, SourceCodeKind.Regular,
                    TextLoader.From(TextAndVersion.Create(SourceText.From(text), VersionStamp.Create())), gen, isGenerated: true));
            }
            var projRefs = s.ProjectRefs.Where(ids.ContainsKey).Select(p => new ProjectReference(ids[p])).ToList();
            var metaRefs = s.References.Select(MetaRef).ToList();
            infos.Add(ProjectInfo.Create(pid, VersionStamp.Create(), s.Name, s.AssemblyName, s.Language, filePath: s.Path,
                compilationOptions: co, parseOptions: po, documents: docs, projectReferences: projRefs, metadataReferences: metaRefs));
        }
        ws.AddSolution(SolutionInfo.Create(SolutionId.CreateNewId(), VersionStamp.Create(), projects: infos));
        return (ws, specs);
    }

    /// <summary>沒有專案的檔案：建立「雜項」專案（只有基本的 .NET 參考）</summary>
    public static ProjectSpec MiscSpec(string language, string dir)
    {
        var spec = new ProjectSpec
        {
            Path = System.IO.Path.Combine(dir, language == LanguageNames.VisualBasic ? "(雜項檔案).vbproj" : "(雜項檔案).csproj"),
            Dir = dir,
            Name = language == LanguageNames.VisualBasic ? "雜項檔案 (VB)" : "雜項檔案 (C#)",
            Language = language,
            SdkStyle = true,
            Tfm = "net" + Environment.Version.Major + ".0",
            OutputType = "Library",
            Misc = true,
        };
        spec.AssemblyName = language == LanguageNames.VisualBasic ? "MiscVB" : "MiscCS";
        if (language == LanguageNames.VisualBasic)
            spec.Imports.AddRange(new[] { "Microsoft.VisualBasic", "System", "System.Collections", "System.Collections.Generic", "System.Data", "System.Diagnostics", "System.Linq", "System.Xml.Linq", "System.Threading.Tasks" });
        else
            spec.Imports.AddRange(new[] { "global::System", "global::System.Collections.Generic", "global::System.IO", "global::System.Linq", "global::System.Threading.Tasks" });
        ResolveReferences(spec);
        return spec;
    }
}

/// <summary>讀檔：有 BOM 依 BOM；合法的 UTF-8 用 UTF-8；否則用預設編碼（例如 Big5）</summary>
public sealed class SmartTextLoader : TextLoader
{
    private readonly string path;
    public SmartTextLoader(string path) { this.path = path; }


    public override async Task<TextAndVersion> LoadTextAndVersionAsync(LoadTextOptions options, CancellationToken cancellationToken)
    {
        var bytes = await File.ReadAllBytesAsync(path, cancellationToken);
        var version = VersionStamp.Create(File.GetLastWriteTimeUtc(path));
        return TextAndVersion.Create(Decode(bytes), version, path);
    }

    static readonly UTF8Encoding StrictUtf8 = new(false, true);

    public static SourceText Decode(byte[] bytes)
    {
        Encoding enc;
        int skip = 0;
        if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) { enc = new UTF8Encoding(true); skip = 3; }
        else if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE) { enc = Encoding.Unicode; skip = 2; }
        else if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF) { enc = Encoding.BigEndianUnicode; skip = 2; }
        else
        {
            try
            {
                var s = StrictUtf8.GetString(bytes);
                return SourceText.From(s, new UTF8Encoding(false));
            }
            catch (DecoderFallbackException) { enc = ProjectLoader.FallbackEncoding; }
        }
        return SourceText.From(enc.GetString(bytes, skip, bytes.Length - skip), enc);
    }
}
