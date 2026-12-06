// LSP 要求處理：自動完成、提示、簽章說明、移至定義、尋找參考、重新命名、格式化、錯誤清單
using System.Collections.Concurrent;
using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Formatting;
using Microsoft.CodeAnalysis.Host;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.QuickInfo;
using Microsoft.CodeAnalysis.Rename;
using Microsoft.CodeAnalysis.Tags;
using Microsoft.CodeAnalysis.Text;

namespace FvsRoslyn;

public sealed class Server
{
    private readonly JsonRpc rpc;
    private readonly object gate = new();
    private readonly HostServices host = MefHostServices.Create(MefHostServices.DefaultAssemblies);
    private AdhocWorkspace ws;
    private List<ProjectSpec> specs = new();
    private string root;
    private string solutionFile;
    private readonly Dictionary<string, SourceText> openDocs = new(ProjectLoader.PathComparer); // 已開啟的文件（路徑 → 內容）
    private readonly ConcurrentDictionary<string, CancellationTokenSource> running = new();
    private CancellationTokenSource diagCts;
    private FileSystemWatcher watcher;
    private readonly HashSet<string> changedFiles = new(ProjectLoader.PathComparer);
    private Timer reloadTimer;
    private bool needFullReload;
    private int tabSize = 4;
    private bool insertSpaces = true;
    public bool Exited { get; private set; }

    public Server(JsonRpc rpc)
    {
        this.rpc = rpc;
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    }

    // ------------------------------------------------------------------ 訊息分派

    public void Dispatch(JsonNode msg)
    {
        var method = (string)msg["method"];
        var id = msg["id"];
        var p = msg["params"];
        if (method == null) return; // 用戶端的回應（例如 workDoneProgress/create）
        try
        {
            switch (method)
            {
                case "initialize": Initialize(id, p); return;
                case "initialized": return;
                case "shutdown": _ = rpc.Reply(id, null); return;
                case "exit": Exited = true; return;
                case "$/cancelRequest":
                    if (running.TryRemove(p?["id"]?.ToJsonString() ?? "", out var cts)) cts.Cancel();
                    return;
                case "textDocument/didOpen": DidOpen(p); return;
                case "textDocument/didChange": DidChange(p); return;
                case "textDocument/didClose": DidClose(p); return;
                case "textDocument/didSave": return;
                case "workspace/didChangeConfiguration": return;
                case "workspace/didChangeWatchedFiles": FilesChanged(p); return;
            }
            if (id == null) return; // 其他通知
            Solution snapshot;
            lock (gate) snapshot = ws?.CurrentSolution;
            var key = id.ToJsonString();
            var source = new CancellationTokenSource();
            running[key] = source;
            _ = Task.Run(async () =>
            {
                try
                {
                    var result = await Handle(method, p, snapshot, source.Token);
                    await rpc.Reply(id, result);
                }
                catch (OperationCanceledException)
                {
                    await rpc.ReplyError(id, -32800, "已取消");
                }
                catch (UserError e)
                {
                    await rpc.ReplyError(id, -32803, e.Message);
                }
                catch (Exception e)
                {
                    JsonRpc.Log($"{method} 失敗：{e}");
                    await rpc.ReplyError(id, -32603, e.Message);
                }
                finally { running.TryRemove(key, out _); }
            });
        }
        catch (Exception e)
        {
            JsonRpc.Log($"{method} 失敗：{e}");
            if (id != null) _ = rpc.ReplyError(id, -32603, e.Message);
        }
    }

    sealed class UserError : Exception
    {
        public UserError(string m) : base(m) { }
    }

    async Task<JsonNode> Handle(string method, JsonNode p, Solution sol, CancellationToken ct)
    {
        if (sol == null) return null;
        switch (method)
        {
            case "textDocument/completion": return await Completion(p, sol, ct);
            case "completionItem/resolve": return await ResolveCompletion(p, ct);
            case "textDocument/hover": return await Hover(p, sol, ct);
            case "textDocument/signatureHelp": return await SignatureHelp(p, sol, ct);
            case "textDocument/definition": return await Definition(p, sol, ct, typeDef: false);
            case "textDocument/typeDefinition": return await Definition(p, sol, ct, typeDef: true);
            case "textDocument/implementation": return await Implementation(p, sol, ct);
            case "textDocument/references": return await References(p, sol, ct);
            case "textDocument/documentHighlight": return await Highlights(p, sol, ct);
            case "textDocument/prepareRename": return await PrepareRename(p, sol, ct);
            case "textDocument/rename": return await Rename(p, sol, ct);
            case "textDocument/formatting": return await Format(p, sol, ct, range: false);
            case "textDocument/rangeFormatting": return await Format(p, sol, ct, range: true);
            case "fvs/projects": return JsonValue.Create(Describe());
            default: return null;
        }
    }

    // ------------------------------------------------------------------ 初始化與工作區

    void Initialize(JsonNode id, JsonNode p)
    {
        var locale = (string)p?["locale"] ?? "zh-TW";
        try
        {
            var culture = CultureInfo.GetCultureInfo(locale.Equals("zh-tw", StringComparison.OrdinalIgnoreCase) ? "zh-Hant" : locale);
            CultureInfo.DefaultThreadCurrentUICulture = culture;
            CultureInfo.CurrentUICulture = culture;
        }
        catch { }
        var enc = (string)p?["initializationOptions"]?["fallbackEncoding"];
        if (!string.IsNullOrEmpty(enc))
        {
            try { ProjectLoader.FallbackEncoding = Encoding.GetEncoding(enc.Equals("cp950", StringComparison.OrdinalIgnoreCase) ? "big5" : enc); }
            catch { }
        }
        var rootUri = (string)p?["rootUri"];
        root = rootUri != null ? new Uri(rootUri).LocalPath : (string)p?["rootPath"] ?? Directory.GetCurrentDirectory();
        var caps = new JsonObject
        {
            ["textDocumentSync"] = new JsonObject { ["openClose"] = true, ["change"] = 2, ["save"] = false },
            ["completionProvider"] = new JsonObject
            {
                ["resolveProvider"] = true,
                ["triggerCharacters"] = new JsonArray(".", " ", "(", "<", "#", "@", "\"", ":"),
            },
            ["hoverProvider"] = true,
            ["signatureHelpProvider"] = new JsonObject { ["triggerCharacters"] = new JsonArray("(", ","), ["retriggerCharacters"] = new JsonArray(")") },
            ["definitionProvider"] = true,
            ["typeDefinitionProvider"] = true,
            ["implementationProvider"] = true,
            ["referencesProvider"] = true,
            ["documentHighlightProvider"] = true,
            ["renameProvider"] = new JsonObject { ["prepareProvider"] = true },
            ["documentFormattingProvider"] = true,
            ["documentRangeFormattingProvider"] = true,
        };
        _ = rpc.Reply(id, new JsonObject { ["capabilities"] = caps, ["serverInfo"] = new JsonObject { ["name"] = "FvsRoslyn", ["version"] = "1.0" } });
        // 背景載入專案，載入期間顯示進度
        _ = Task.Run(async () =>
        {
            var token = "fvs-load";
            await rpc.Request("window/workDoneProgress/create", new JsonObject { ["token"] = token });
            await rpc.Notify("$/progress", new JsonObject { ["token"] = token, ["value"] = new JsonObject { ["kind"] = "begin", ["title"] = "載入專案" } });
            try { LoadFolder(root); }
            catch (Exception e) { JsonRpc.Log($"載入專案失敗：{e}"); }
            await rpc.Notify("$/progress", new JsonObject { ["token"] = token, ["value"] = new JsonObject { ["kind"] = "end" } });
            StartWatcher();
            // 預先建立編譯（第一次自動完成比較快）
            Solution s;
            lock (gate) s = ws.CurrentSolution;
            foreach (var proj in s.Projects.Take(8)) _ = proj.GetCompilationAsync();
            ScheduleDiagnostics(0);
        });
    }

    public void LoadFolder(string folder)
    {
        root ??= folder;
        var files = ProjectLoader.FindProjects(folder, out solutionFile);
        var list = new List<ProjectSpec>();
        foreach (var f in files)
        {
            try { list.Add(ProjectLoader.ReadProject(f)); }
            catch (Exception e) { JsonRpc.Log($"無法讀取專案 {f}：{e.Message}"); }
        }
        var (w, sp) = ProjectLoader.Build(list, host);
        lock (gate)
        {
            var old = ws;
            ws = w;
            specs = sp;
            // 已開啟的文件：套用編輯器中的內容；不在專案中的放進雜項專案
            foreach (var (path, text) in openDocs) ApplyOpenText(path, text);
            old?.Dispose();
        }
        JsonRpc.Log(Describe());
    }

    public string Describe()
    {
        var sb = new StringBuilder();
        sb.AppendLine($"資料夾：{root}");
        if (solutionFile != null) sb.AppendLine($"方案：{solutionFile}");
        foreach (var s in specs)
        {
            sb.AppendLine($"- {s.Name}（{(s.Language == LanguageNames.VisualBasic ? "VB" : "C#")}，{(s.SdkStyle ? s.Tfm : ".NET Framework " + s.FrameworkVersion)}，{s.Sources.Count} 個檔案，{s.References.Count} 個參考）");
            if (s.RefsNote.Length > 0) sb.AppendLine($"  參考組件：{s.RefsNote}");
        }
        return sb.ToString();
    }

    /// <summary>找出（或建立）檔案對應的文件；呼叫端需持有 gate</summary>
    DocumentId EnsureDocument(string path)
    {
        var sol = ws.CurrentSolution;
        var ids = sol.GetDocumentIdsWithFilePath(path);
        if (!ids.IsEmpty) return ids[0];
        var lang = path.EndsWith(".vb", StringComparison.OrdinalIgnoreCase) ? LanguageNames.VisualBasic : path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) ? LanguageNames.CSharp : null;
        if (lang == null) return null;
        var misc = sol.Projects.FirstOrDefault(pr => pr.Language == lang && specs.Any(s => s.Misc && s.Path == pr.FilePath));
        if (misc == null)
        {
            var spec = ProjectLoader.MiscSpec(lang, root ?? Path.GetDirectoryName(path));
            specs.Add(spec);
            var (co, po) = ProjectLoader.Options(spec);
            var pid = ProjectId.CreateNewId(spec.Name);
            var docs = new List<DocumentInfo>();
            if (lang == LanguageNames.CSharp)
            {
                var text = string.Join("\n", spec.Imports.Select(i => $"global using {i};")) + "\n";
                docs.Add(DocumentInfo.Create(DocumentId.CreateNewId(pid), "MiscGlobalUsings.g.cs", null, SourceCodeKind.Regular, TextLoader.From(TextAndVersion.Create(SourceText.From(text), VersionStamp.Create())), null, isGenerated: true));
            }
            var info = ProjectInfo.Create(pid, VersionStamp.Create(), spec.Name, spec.AssemblyName, lang, filePath: spec.Path,
                compilationOptions: co, parseOptions: po, documents: docs, metadataReferences: spec.References.Select(ProjectLoader.MetaRef));
            ws.AddProject(info);
            misc = ws.CurrentSolution.GetProject(pid);
        }
        var did = DocumentId.CreateNewId(misc.Id, path);
        var newSol = ws.CurrentSolution.AddDocument(DocumentInfo.Create(did, Path.GetFileName(path), null, SourceCodeKind.Regular,
            new SmartTextLoader(path), path));
        ws.TryApplyChanges(newSol);
        return did;
    }

    void ApplyOpenText(string path, SourceText text)
    {
        var id = EnsureDocument(path);
        if (id == null) return;
        var sol = ws.CurrentSolution;
        foreach (var did in sol.GetDocumentIdsWithFilePath(path)) sol = sol.WithDocumentText(did, text, PreservationMode.PreserveIdentity);
        ws.TryApplyChanges(sol);
    }

    static string PathOf(string uri)
    {
        try { return Path.GetFullPath(new Uri(uri).LocalPath); }
        catch { return uri; }
    }

    static string UriOf(string path) => new Uri(path).AbsoluteUri;

    void DidOpen(JsonNode p)
    {
        var td = p["textDocument"];
        var path = PathOf((string)td["uri"]);
        var text = SourceText.From((string)td["text"] ?? "");
        lock (gate)
        {
            openDocs[path] = text;
            if (ws != null) ApplyOpenText(path, text);
        }
        ScheduleDiagnostics(150);
    }

    void DidChange(JsonNode p)
    {
        var path = PathOf((string)p["textDocument"]["uri"]);
        lock (gate)
        {
            if (!openDocs.TryGetValue(path, out var text)) return;
            foreach (var c in p["contentChanges"].AsArray())
            {
                var range = c["range"];
                var newText = (string)c["text"] ?? "";
                if (range == null) text = SourceText.From(newText);
                else
                {
                    var span = ToSpan(text, range);
                    text = text.WithChanges(new TextChange(span, newText));
                }
            }
            openDocs[path] = text;
            if (ws != null) ApplyOpenText(path, text);
        }
        ScheduleDiagnostics(600);
    }

    void DidClose(JsonNode p)
    {
        var path = PathOf((string)p["textDocument"]["uri"]);
        lock (gate)
        {
            openDocs.Remove(path);
            if (ws != null)
            {
                // 恢復成磁碟上的內容；雜項檔案直接移除
                var sol = ws.CurrentSolution;
                foreach (var did in sol.GetDocumentIdsWithFilePath(path))
                {
                    var proj = sol.GetProject(did.ProjectId);
                    if (specs.Any(s => s.Misc && s.Path == proj.FilePath)) sol = sol.RemoveDocument(did);
                    else if (File.Exists(path)) sol = sol.WithDocumentTextLoader(did, new SmartTextLoader(path), PreservationMode.PreserveValue);
                }
                ws.TryApplyChanges(sol);
            }
        }
        _ = rpc.Notify("textDocument/publishDiagnostics", new JsonObject { ["uri"] = (string)p["textDocument"]["uri"], ["diagnostics"] = new JsonArray() });
    }

    // ------------------------------------------------------------------ 檔案變更（git checkout、外部編輯）

    void StartWatcher()
    {
        try
        {
            watcher = new FileSystemWatcher(root) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.DirectoryName };
            FileSystemEventHandler h = (_, e) => OnFsEvent(e.FullPath);
            watcher.Changed += h;
            watcher.Created += h;
            watcher.Deleted += h;
            watcher.Renamed += (_, e) => { OnFsEvent(e.OldFullPath); OnFsEvent(e.FullPath); };
            watcher.EnableRaisingEvents = true;
        }
        catch (Exception e) { JsonRpc.Log($"無法監看資料夾：{e.Message}"); }
    }

    void OnFsEvent(string path)
    {
        var lower = path.ToLowerInvariant();
        if (lower.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}") && !lower.EndsWith("project.assets.json")) return;
        if (lower.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}") || lower.Contains($"{Path.DirectorySeparatorChar}.git")) return;
        bool src = lower.EndsWith(".vb") || lower.EndsWith(".cs");
        bool proj = lower.EndsWith("proj") || lower.EndsWith(".sln") || lower.EndsWith(".slnx") || lower.EndsWith(".props") || lower.EndsWith("project.assets.json");
        if (!src && !proj) return;
        lock (changedFiles)
        {
            if (proj) needFullReload = true;
            changedFiles.Add(path);
            reloadTimer ??= new Timer(_ => ProcessFileChanges());
            reloadTimer.Change(800, Timeout.Infinite);
        }
    }

    void FilesChanged(JsonNode p)
    {
        foreach (var c in p?["changes"]?.AsArray() ?? new JsonArray()) OnFsEvent(PathOf((string)c["uri"]));
    }

    void ProcessFileChanges()
    {
        List<string> files;
        bool full;
        lock (changedFiles)
        {
            files = changedFiles.ToList();
            changedFiles.Clear();
            full = needFullReload;
            needFullReload = false;
        }
        try
        {
            if (!full)
            {
                lock (gate)
                {
                    var sol = ws.CurrentSolution;
                    foreach (var f in files)
                    {
                        if (openDocs.ContainsKey(f)) continue;
                        var ids = sol.GetDocumentIdsWithFilePath(f);
                        bool exists = File.Exists(f);
                        if (ids.IsEmpty && exists) { full = true; break; } // 新檔案：SDK 樣式專案會自動包含
                        foreach (var did in ids)
                        {
                            if (!exists) { full = true; break; }
                            sol = sol.WithDocumentTextLoader(did, new SmartTextLoader(f), PreservationMode.PreserveValue);
                        }
                    }
                    if (!full) ws.TryApplyChanges(sol);
                }
            }
            if (full) LoadFolder(root);
            ScheduleDiagnostics(100);
        }
        catch (Exception e) { JsonRpc.Log($"重新載入失敗：{e.Message}"); }
    }

    // ------------------------------------------------------------------ 錯誤清單

    void ScheduleDiagnostics(int delayMs)
    {
        CancellationTokenSource cts;
        lock (gate)
        {
            diagCts?.Cancel();
            diagCts = cts = new CancellationTokenSource();
        }
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(delayMs, cts.Token);
                List<string> paths;
                Solution sol;
                lock (gate)
                {
                    if (ws == null) return;
                    paths = openDocs.Keys.ToList();
                    sol = ws.CurrentSolution;
                }
                foreach (var path in paths)
                {
                    cts.Token.ThrowIfCancellationRequested();
                    var ids = sol.GetDocumentIdsWithFilePath(path);
                    if (ids.IsEmpty) continue;
                    var doc = sol.GetDocument(ids[0]);
                    var model = await doc.GetSemanticModelAsync(cts.Token);
                    var text = await doc.GetTextAsync(cts.Token);
                    var spec = specs.FirstOrDefault(s => ProjectLoader.PathComparer.Equals(s.Path, doc.Project.FilePath));
                    bool approx = spec != null && spec.ApproximateRefs;
                    var arr = new JsonArray();
                    // 參考組件不完整（例如 macOS 上的 WinForms 專案）：只顯示語法錯誤，避免滿篇誤報
                    var list = approx ? model.SyntaxTree.GetDiagnostics(cts.Token) : model.GetDiagnostics(cancellationToken: cts.Token);
                    foreach (var d in list)
                    {
                        if (d.Severity == DiagnosticSeverity.Hidden) continue;
                        if (!d.Location.IsInSource || d.Location.SourceTree != model.SyntaxTree) continue;
                        var span = d.Location.SourceSpan;
                        var item = new JsonObject
                        {
                            ["range"] = ToRange(text, span),
                            ["severity"] = d.Severity switch { DiagnosticSeverity.Error => 1, DiagnosticSeverity.Warning => 2, _ => 3 },
                            ["code"] = d.Id,
                            ["source"] = doc.Project.Language == LanguageNames.VisualBasic ? "vbc" : "csc",
                            ["message"] = d.GetMessage(CultureInfo.CurrentUICulture),
                        };
                        if (d.Descriptor.CustomTags.Contains(WellKnownDiagnosticTags.Unnecessary)) item["tags"] = new JsonArray(1);
                        arr.Add(item);
                    }
                    await rpc.Notify("textDocument/publishDiagnostics", new JsonObject { ["uri"] = UriOf(path), ["diagnostics"] = arr });
                }
            }
            catch (OperationCanceledException) { }
            catch (Exception e) { JsonRpc.Log($"診斷失敗：{e.Message}"); }
        });
    }

    // ------------------------------------------------------------------ 位置轉換

    static TextSpan ToSpan(SourceText text, JsonNode range)
    {
        int a = ToPos(text, range["start"]);
        int b = ToPos(text, range["end"]);
        return TextSpan.FromBounds(Math.Min(a, b), Math.Max(a, b));
    }

    static int ToPos(SourceText text, JsonNode pos)
    {
        int line = (int)pos["line"];
        int ch = (int)pos["character"];
        if (line >= text.Lines.Count) return text.Length;
        if (line < 0) return 0;
        var l = text.Lines[line];
        return Math.Min(l.Start + Math.Max(0, ch), l.End);
    }

    static JsonObject ToPosition(SourceText text, int pos)
    {
        var lp = text.Lines.GetLinePosition(Math.Clamp(pos, 0, text.Length));
        return new JsonObject { ["line"] = lp.Line, ["character"] = lp.Character };
    }

    static JsonObject ToRange(SourceText text, TextSpan span) => new() { ["start"] = ToPosition(text, span.Start), ["end"] = ToPosition(text, span.End) };

    static JsonObject ToLocation(Location loc)
    {
        var span = loc.GetLineSpan();
        return new JsonObject
        {
            ["uri"] = UriOf(span.Path),
            ["range"] = new JsonObject
            {
                ["start"] = new JsonObject { ["line"] = span.StartLinePosition.Line, ["character"] = span.StartLinePosition.Character },
                ["end"] = new JsonObject { ["line"] = span.EndLinePosition.Line, ["character"] = span.EndLinePosition.Character },
            },
        };
    }

    static async Task<(Document doc, SourceText text, int pos)> At(JsonNode p, Solution sol, CancellationToken ct)
    {
        var path = PathOf((string)p["textDocument"]["uri"]);
        var ids = sol.GetDocumentIdsWithFilePath(path);
        if (ids.IsEmpty) return (null, null, 0);
        var doc = sol.GetDocument(ids[0]);
        var text = await doc.GetTextAsync(ct);
        return (doc, text, p["position"] != null ? ToPos(text, p["position"]) : 0);
    }

    // ------------------------------------------------------------------ 自動完成

    sealed class CompletionCache
    {
        public Document Doc;
        public CompletionList List;
        public int Id;
    }

    private CompletionCache lastCompletion;
    private int completionSeq;

    static readonly Dictionary<string, int> KindMap = new()
    {
        [WellKnownTags.Method] = 2,
        [WellKnownTags.ExtensionMethod] = 2,
        [WellKnownTags.Constant] = 21,
        [WellKnownTags.Field] = 5,
        [WellKnownTags.Local] = 6,
        [WellKnownTags.Parameter] = 6,
        [WellKnownTags.RangeVariable] = 6,
        [WellKnownTags.Class] = 7,
        [WellKnownTags.Module] = 9,
        [WellKnownTags.Interface] = 8,
        [WellKnownTags.Structure] = 22,
        [WellKnownTags.Enum] = 13,
        [WellKnownTags.EnumMember] = 20,
        [WellKnownTags.Delegate] = 7,
        [WellKnownTags.Event] = 23,
        [WellKnownTags.Property] = 10,
        [WellKnownTags.Namespace] = 9,
        [WellKnownTags.Keyword] = 14,
        [WellKnownTags.Snippet] = 15,
        [WellKnownTags.TypeParameter] = 25,
        [WellKnownTags.Label] = 18,
        [WellKnownTags.Operator] = 24,
        [WellKnownTags.Intrinsic] = 14,
        [WellKnownTags.Assembly] = 9,
        [WellKnownTags.File] = 17,
        [WellKnownTags.Folder] = 19,
    };

    async Task<JsonNode> Completion(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, text, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var service = CompletionService.GetService(doc);
        if (service == null) return null;
        var ctx = p["context"];
        var trigger = CompletionTrigger.Invoke;
        if (ctx != null && (int?)ctx["triggerKind"] == 2)
        {
            var ch = ((string)ctx["triggerCharacter"] ?? " ")[0];
            trigger = CompletionTrigger.CreateInsertionTrigger(ch);
            if (!service.ShouldTriggerCompletion(text, pos, trigger)) return new JsonObject { ["isIncomplete"] = false, ["items"] = new JsonArray() };
        }
        var list = await service.GetCompletionsAsync(doc, pos, trigger: trigger, cancellationToken: ct);
        if (list == null) return new JsonObject { ["isIncomplete"] = false, ["items"] = new JsonArray() };
        var cacheId = Interlocked.Increment(ref completionSeq);
        lastCompletion = new CompletionCache { Doc = doc, List = list, Id = cacheId };
        var range = ToRange(text, list.Span);
        var items = new JsonArray();
        int i = 0;
        foreach (var item in list.ItemsList)
        {
            var insert = item.Properties.TryGetValue("InsertionText", out var it) ? it : item.DisplayText;
            int kind = 1;
            foreach (var tag in item.Tags) if (KindMap.TryGetValue(tag, out var k)) { kind = k; break; }
            var label = item.DisplayTextPrefix + item.DisplayText + item.DisplayTextSuffix;
            var o = new JsonObject
            {
                ["label"] = label,
                ["kind"] = kind,
                ["sortText"] = item.SortText,
                ["filterText"] = item.FilterText,
                ["textEdit"] = new JsonObject { ["range"] = range.DeepClone(), ["newText"] = insert },
                ["data"] = new JsonObject { ["c"] = cacheId, ["i"] = i },
            };
            if (!string.IsNullOrEmpty(item.InlineDescription)) o["labelDetails"] = new JsonObject { ["description"] = item.InlineDescription };
            if (item.Rules.MatchPriority == MatchPriority.Preselect) o["preselect"] = true;
            items.Add(o);
            i++;
        }
        return new JsonObject { ["isIncomplete"] = false, ["items"] = items };
    }

    async Task<JsonNode> ResolveCompletion(JsonNode p, CancellationToken ct)
    {
        var result = p.DeepClone();
        var cache = lastCompletion;
        var data = p["data"];
        if (cache == null || data == null || (int)data["c"] != cache.Id) return result;
        int i = (int)data["i"];
        if (i < 0 || i >= cache.List.ItemsList.Count) return result;
        var service = CompletionService.GetService(cache.Doc);
        var desc = await service.GetDescriptionAsync(cache.Doc, cache.List.ItemsList[i], ct);
        if (desc == null || string.IsNullOrWhiteSpace(desc.Text)) return result;
        var lines = desc.Text.Replace("\r\n", "\n").Split('\n', 2);
        result["detail"] = lines[0];
        if (lines.Length > 1 && lines[1].Trim().Length > 0) result["documentation"] = new JsonObject { ["kind"] = "plaintext", ["value"] = lines[1].Trim() };
        return result;
    }

    // ------------------------------------------------------------------ 滑鼠提示

    async Task<JsonNode> Hover(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, text, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var service = QuickInfoService.GetService(doc);
        if (service == null) return null;
        var info = await service.GetQuickInfoAsync(doc, pos, ct);
        if (info == null || info.Sections.IsDefaultOrEmpty) return null;
        var lang = doc.Project.Language == LanguageNames.VisualBasic ? "vb" : "csharp";
        var sb = new StringBuilder();
        foreach (var sec in info.Sections)
        {
            var t = sec.Text;
            if (string.IsNullOrWhiteSpace(t)) continue;
            if (sec.Kind == QuickInfoSectionKinds.Description)
                sb.Append("```").Append(lang).Append('\n').Append(t.Trim()).Append("\n```\n\n");
            else
                sb.Append(EscapeMd(t.Trim()).Replace("\r\n", "\n").Replace("\n", "  \n")).Append("\n\n");
        }
        if (sb.Length == 0) return null;
        return new JsonObject
        {
            ["contents"] = new JsonObject { ["kind"] = "markdown", ["value"] = sb.ToString().TrimEnd() },
            ["range"] = ToRange(text, info.Span),
        };
    }

    static string EscapeMd(string s) => s.Replace("\\", "\\\\").Replace("*", "\\*").Replace("_", "\\_").Replace("<", "&lt;");

    // ------------------------------------------------------------------ 簽章說明

    async Task<JsonNode> SignatureHelp(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, text, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var model = await doc.GetSemanticModelAsync(ct);
        var r = Signatures.Find(model, pos, ct);
        if (r == null || r.Methods.Count == 0) return null;
        var sigs = new JsonArray();
        foreach (var m in r.Methods) sigs.Add(Signatures.ToSignature(m, model, pos, doc.Project.Language));
        int active = r.ActiveIndex(r.ActiveParameter);
        return new JsonObject { ["signatures"] = sigs, ["activeSignature"] = active, ["activeParameter"] = r.ActiveParameter };
    }

    // ------------------------------------------------------------------ 移至定義、參考

    static async Task<ISymbol> SymbolAt(Document doc, int pos, CancellationToken ct)
    {
        var sym = await SymbolFinder.FindSymbolAtPositionAsync(doc, pos, ct);
        if (sym == null && pos > 0) sym = await SymbolFinder.FindSymbolAtPositionAsync(doc, pos - 1, ct);
        if (sym is IAliasSymbol alias) sym = alias.Target;
        // 跨語言（VB 參考 C# 專案）時拿到的是中繼資料符號：換回原始碼中的定義
        if (sym != null && !sym.Locations.Any(l => l.IsInSource))
            sym = await SymbolFinder.FindSourceDefinitionAsync(sym, doc.Project.Solution, ct) ?? sym;
        return sym;
    }

    async Task<JsonNode> Definition(JsonNode p, Solution sol, CancellationToken ct, bool typeDef)
    {
        var (doc, _, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null) return new JsonArray();
        if (typeDef)
        {
            sym = sym switch
            {
                ILocalSymbol l => l.Type,
                IParameterSymbol pa => pa.Type,
                IFieldSymbol f => f.Type,
                IPropertySymbol pr => pr.Type,
                IMethodSymbol me => me.ReturnType,
                IEventSymbol ev => ev.Type,
                _ => sym,
            };
        }
        // 先找原始定義（例如泛型的建構、partial 方法）
        var src = await SymbolFinder.FindSourceDefinitionAsync(sym, sol, ct) ?? sym;
        var arr = new JsonArray();
        foreach (var loc in src.Locations.Where(l => l.IsInSource)) arr.Add(ToLocation(loc));
        return arr;
    }

    async Task<JsonNode> Implementation(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, _, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null) return new JsonArray();
        var arr = new JsonArray();
        IEnumerable<ISymbol> impls = sym switch
        {
            INamedTypeSymbol t when t.TypeKind == TypeKind.Interface => (await SymbolFinder.FindImplementationsAsync(t, sol, cancellationToken: ct)).Cast<ISymbol>(),
            INamedTypeSymbol t => (await SymbolFinder.FindDerivedClassesAsync(t, sol, cancellationToken: ct)).Cast<ISymbol>(),
            _ => (await SymbolFinder.FindImplementationsAsync(sym, sol, cancellationToken: ct)).Concat(await SymbolFinder.FindOverridesAsync(sym, sol, cancellationToken: ct)),
        };
        foreach (var s in impls)
            foreach (var loc in s.Locations.Where(l => l.IsInSource)) arr.Add(ToLocation(loc));
        return arr;
    }

    async Task<JsonNode> References(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, _, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null) return new JsonArray();
        bool includeDecl = (bool?)p["context"]?["includeDeclaration"] ?? true;
        var arr = new JsonArray();
        var seen = new HashSet<string>();
        void Add(Location loc)
        {
            if (!loc.IsInSource) return;
            var key = loc.SourceTree.FilePath + ":" + loc.SourceSpan.Start;
            if (seen.Add(key)) arr.Add(ToLocation(loc));
        }
        foreach (var rs in await SymbolFinder.FindReferencesAsync(sym, sol, ct))
        {
            if (includeDecl) foreach (var l in rs.Definition.Locations) Add(l);
            foreach (var r in rs.Locations) Add(r.Location);
        }
        return arr;
    }

    async Task<JsonNode> Highlights(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, text, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null || sym is INamespaceSymbol) return new JsonArray();
        var arr = new JsonArray();
        var tree = await doc.GetSyntaxTreeAsync(ct);
        var refs = await SymbolFinder.FindReferencesAsync(sym, sol, ImmutableHashSet.Create(doc), ct);
        var seen = new HashSet<int>();
        foreach (var rs in refs)
        {
            foreach (var l in rs.Definition.Locations.Where(l => l.SourceTree == tree))
                if (seen.Add(l.SourceSpan.Start)) arr.Add(new JsonObject { ["range"] = ToRange(text, l.SourceSpan), ["kind"] = 3 });
            foreach (var r in rs.Locations.Where(r => r.Location.SourceTree == tree))
                if (seen.Add(r.Location.SourceSpan.Start)) arr.Add(new JsonObject { ["range"] = ToRange(text, r.Location.SourceSpan), ["kind"] = 2 });
        }
        return arr;
    }

    // ------------------------------------------------------------------ 重新命名

    async Task<JsonNode> PrepareRename(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, text, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null) throw new UserError("這個位置無法重新命名");
        if (!sym.Locations.Any(l => l.IsInSource)) throw new UserError($"「{sym.Name}」定義在參考組件中，無法重新命名");
        var root = await doc.GetSyntaxRootAsync(ct);
        var token = root.FindToken(pos);
        if (!token.Span.Contains(pos) && pos > 0) token = root.FindToken(pos - 1);
        var name = token.ValueText;
        return new JsonObject { ["range"] = ToRange(text, token.Span), ["placeholder"] = name };
    }

    async Task<JsonNode> Rename(JsonNode p, Solution sol, CancellationToken ct)
    {
        var (doc, _, pos) = await At(p, sol, ct);
        if (doc == null) return null;
        var newName = ((string)p["newName"] ?? "").Trim();
        var sym = await SymbolAt(doc, pos, ct);
        if (sym == null) throw new UserError("這個位置無法重新命名");
        if (!sym.Locations.Any(l => l.IsInSource)) throw new UserError($"「{sym.Name}」定義在參考組件中，無法重新命名");
        var newSol = await Renamer.RenameSymbolAsync(sol, sym, new SymbolRenameOptions(), newName, ct);
        var changes = new JsonObject();
        foreach (var pc in newSol.GetChanges(sol).GetProjectChanges())
        {
            foreach (var did in pc.GetChangedDocuments(onlyGetDocumentsWithTextChanges: true))
            {
                var oldDoc = sol.GetDocument(did);
                var nd = newSol.GetDocument(did);
                if (oldDoc?.FilePath == null || !File.Exists(oldDoc.FilePath) && !openDocs.ContainsKey(oldDoc.FilePath)) continue;
                var oldText = await oldDoc.GetTextAsync(ct);
                var edits = new JsonArray();
                foreach (var c in await nd.GetTextChangesAsync(oldDoc, ct))
                    edits.Add(new JsonObject { ["range"] = ToRange(oldText, c.Span), ["newText"] = c.NewText });
                var uri = UriOf(oldDoc.FilePath);
                if (edits.Count > 0 && !changes.ContainsKey(uri)) changes[uri] = edits;
            }
        }
        return new JsonObject { ["changes"] = changes };
    }

    // ------------------------------------------------------------------ 格式化

    async Task<JsonNode> Format(JsonNode p, Solution sol, CancellationToken ct, bool range)
    {
        var (doc, text, _) = await At(p, sol, ct);
        if (doc == null) return null;
        var opts = p["options"];
        if (opts != null)
        {
            tabSize = (int?)opts["tabSize"] ?? tabSize;
            insertSpaces = (bool?)opts["insertSpaces"] ?? insertSpaces;
        }
        var lang = doc.Project.Language;
        var optionSet = sol.Options
            .WithChangedOption(FormattingOptions.TabSize, lang, tabSize)
            .WithChangedOption(FormattingOptions.IndentationSize, lang, tabSize)
            .WithChangedOption(FormattingOptions.UseTabs, lang, !insertSpaces);
        Document formatted = range
            ? await Formatter.FormatAsync(doc, ToSpan(text, p["range"]), optionSet, ct)
            : await Formatter.FormatAsync(doc, optionSet, ct);
        var arr = new JsonArray();
        foreach (var c in await formatted.GetTextChangesAsync(doc, ct))
            arr.Add(new JsonObject { ["range"] = ToRange(text, c.Span), ["newText"] = c.NewText });
        return arr;
    }
}

/// <summary>簽章說明：找出游標所在的呼叫與候選方法</summary>
public static class Signatures
{
    public sealed class Result
    {
        public List<IMethodSymbol> Methods = new();
        public int ActiveParameter;
        public IMethodSymbol Chosen;

        public int ActiveIndex(int param)
        {
            if (Chosen != null)
            {
                var i = Methods.FindIndex(m => SymbolEqualityComparer.Default.Equals(m, Chosen) || SymbolEqualityComparer.Default.Equals(m.OriginalDefinition, Chosen.OriginalDefinition));
                if (i >= 0) return i;
            }
            var j = Methods.FindIndex(m => m.Parameters.Length > param || m.Parameters.Any(x => x.IsParams));
            return Math.Max(0, j);
        }
    }

    public static Result Find(SemanticModel model, int pos, CancellationToken ct)
    {
        var root = model.SyntaxTree.GetRoot(ct);
        var token = root.FindToken(Math.Max(0, pos - 1));
        for (var node = token.Parent; node != null; node = node.Parent)
        {
            if (node is Microsoft.CodeAnalysis.CSharp.Syntax.ArgumentListSyntax cal)
            {
                if (pos <= cal.OpenParenToken.SpanStart || (!cal.CloseParenToken.IsMissing && pos > cal.CloseParenToken.SpanStart)) continue;
                var r = new Result { ActiveParameter = cal.Arguments.GetSeparators().Count(s => s.SpanStart < pos) };
                if (cal.Parent is Microsoft.CodeAnalysis.CSharp.Syntax.InvocationExpressionSyntax inv) FillInvocation(r, model, inv.Expression, inv, ct);
                else if (cal.Parent is Microsoft.CodeAnalysis.CSharp.Syntax.BaseObjectCreationExpressionSyntax oc) FillCreation(r, model, oc, pos, ct);
                else if (cal.Parent is Microsoft.CodeAnalysis.CSharp.Syntax.ConstructorInitializerSyntax ci) FillInvocation(r, model, ci, ci, ct);
                if (r.Methods.Count > 0) return r;
            }
            else if (node is Microsoft.CodeAnalysis.VisualBasic.Syntax.ArgumentListSyntax val)
            {
                if (pos <= val.OpenParenToken.SpanStart || (!val.CloseParenToken.IsMissing && pos > val.CloseParenToken.SpanStart)) continue;
                var r = new Result { ActiveParameter = val.Arguments.GetSeparators().Count(s => s.SpanStart < pos) };
                if (val.Parent is Microsoft.CodeAnalysis.VisualBasic.Syntax.InvocationExpressionSyntax inv && inv.Expression != null) FillInvocation(r, model, inv.Expression, inv, ct);
                else if (val.Parent is Microsoft.CodeAnalysis.VisualBasic.Syntax.ObjectCreationExpressionSyntax oc) FillCreation(r, model, oc, pos, ct);
                if (r.Methods.Count > 0) return r;
            }
        }
        return null;
    }

    static void FillInvocation(Result r, SemanticModel model, SyntaxNode expr, SyntaxNode invocation, CancellationToken ct)
    {
        var group = model.GetMemberGroup(expr, ct).OfType<IMethodSymbol>().ToList();
        var info = model.GetSymbolInfo(invocation, ct);
        r.Chosen = info.Symbol as IMethodSymbol;
        if (group.Count == 0)
        {
            if (info.Symbol is IMethodSymbol m) group.Add(m);
            group.AddRange(info.CandidateSymbols.OfType<IMethodSymbol>());
        }
        var within = model.GetEnclosingSymbol(invocation.SpanStart, ct)?.ContainingType;
        r.Methods = group.Where(m => within == null || model.Compilation.IsSymbolAccessibleWithin(m, within))
            .GroupBy(m => m.ToDisplayString()).Select(g => g.First()).OrderBy(m => m.Parameters.Length).ToList();
    }

    static void FillCreation(Result r, SemanticModel model, SyntaxNode creation, int pos, CancellationToken ct)
    {
        if (model.GetTypeInfo(creation, ct).Type is not INamedTypeSymbol type) return;
        var within = model.GetEnclosingSymbol(pos, ct)?.ContainingType;
        r.Chosen = model.GetSymbolInfo(creation, ct).Symbol as IMethodSymbol;
        r.Methods = type.InstanceConstructors.Where(c => !c.IsImplicitlyDeclared || c.Parameters.Length == 0)
            .Where(c => within == null || model.Compilation.IsSymbolAccessibleWithin(c, within))
            .OrderBy(c => c.Parameters.Length).ToList();
    }

    public static JsonObject ToSignature(IMethodSymbol m, SemanticModel model, int pos, string language)
    {
        bool vb = language == LanguageNames.VisualBasic;
        var sb = new StringBuilder();
        var typeName = m.ContainingType?.ToMinimalDisplayString(model, pos) ?? "";
        var ps = new JsonArray();
        if (!vb && m.MethodKind != MethodKind.Constructor) sb.Append(m.ReturnType.ToMinimalDisplayString(model, pos)).Append(' ');
        if (m.MethodKind == MethodKind.Constructor) sb.Append(vb ? typeName + ".New" : typeName);
        else if (m.MethodKind == MethodKind.ReducedExtension || m.IsStatic) sb.Append(typeName).Append('.').Append(m.Name);
        else sb.Append(m.Name);
        if (m.TypeArguments.Length > 0 && m.MethodKind != MethodKind.Constructor)
            sb.Append(vb ? "(Of " : "<").Append(string.Join(", ", m.TypeArguments.Select(t => t.ToMinimalDisplayString(model, pos)))).Append(vb ? ")" : ">");
        sb.Append('(');
        var paramDocs = ParamDocs(m);
        for (int i = 0; i < m.Parameters.Length; i++)
        {
            if (i > 0) sb.Append(", ");
            var prm = m.Parameters[i];
            int start = sb.Length;
            sb.Append(prm.ToMinimalDisplayString(model, pos, ParamFormat));
            var po = new JsonObject { ["label"] = new JsonArray(start, sb.Length) };
            if (paramDocs.TryGetValue(prm.Name, out var pd)) po["documentation"] = pd;
            ps.Add(po);
        }
        sb.Append(')');
        if (vb && !m.ReturnsVoid && m.MethodKind != MethodKind.Constructor) sb.Append(" As ").Append(m.ReturnType.ToMinimalDisplayString(model, pos));
        var sig = new JsonObject { ["label"] = sb.ToString(), ["parameters"] = ps };
        var summary = Summary(m);
        if (summary.Length > 0) sig["documentation"] = summary;
        return sig;
    }

    static readonly SymbolDisplayFormat ParamFormat = SymbolDisplayFormat.MinimallyQualifiedFormat
        .WithParameterOptions(SymbolDisplayParameterOptions.IncludeName | SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeParamsRefOut | SymbolDisplayParameterOptions.IncludeDefaultValue | SymbolDisplayParameterOptions.IncludeOptionalBrackets);

    static XElement DocXml(ISymbol s)
    {
        try
        {
            var xml = s.GetDocumentationCommentXml(expandIncludes: true);
            if (string.IsNullOrWhiteSpace(xml)) return null;
            return XElement.Parse(xml.Trim().StartsWith("<member") || xml.Trim().StartsWith("<doc") ? xml : "<doc>" + xml + "</doc>");
        }
        catch { return null; }
    }

    static string Plain(XElement e)
    {
        if (e == null) return "";
        var sb = new StringBuilder();
        foreach (var n in e.Nodes())
        {
            if (n is XText t) sb.Append(t.Value);
            else if (n is XElement x)
            {
                var cref = (string)x.Attribute("cref") ?? (string)x.Attribute("name") ?? (string)x.Attribute("langword");
                if (x.Name.LocalName is "see" or "paramref" or "typeparamref") sb.Append(cref != null ? cref.Split(':').Last() : Plain(x));
                else sb.Append(Plain(x));
            }
        }
        return System.Text.RegularExpressions.Regex.Replace(sb.ToString(), @"\s+", " ").Trim();
    }

    static string Summary(ISymbol s) => Plain(DocXml(s)?.Element("summary"));

    static Dictionary<string, string> ParamDocs(IMethodSymbol m)
    {
        var d = new Dictionary<string, string>();
        var x = DocXml(m);
        if (x == null) return d;
        foreach (var p in x.Elements("param")) { var n = (string)p.Attribute("name"); if (n != null) d[n] = Plain(p); }
        return d;
    }
}
