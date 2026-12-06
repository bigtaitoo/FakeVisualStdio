// FakeVisualStudio 的 VB.NET／C# 語言服務：以標準輸入輸出提供 LSP
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace FvsRoslyn;

public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        if (args.Contains("--version"))
        {
            Console.WriteLine($"FvsRoslyn {typeof(Program).Assembly.GetName().Version} / Roslyn {typeof(Microsoft.CodeAnalysis.Compilation).Assembly.GetName().Version}");
            return 0;
        }
        var stdin = Console.OpenStandardInput();
        var stdout = Console.OpenStandardOutput();
        var rpc = new JsonRpc(stdin, stdout);
        var server = new Server(rpc);
        if (args.Contains("--check"))
        {
            // 自我測試：載入資料夾並列出專案
            var root = args.SkipWhile(a => a != "--check").Skip(1).FirstOrDefault() ?? Directory.GetCurrentDirectory();
            server.LoadFolder(root);
            return 0;
        }
        await rpc.RunAsync(server);
        return 0;
    }
}

/// <summary>LSP 訊息框架（Content-Length）</summary>
public sealed class JsonRpc
{
    private readonly Stream input;
    private readonly Stream output;
    private readonly SemaphoreSlim writeLock = new(1, 1);
    private int seq;

    public JsonRpc(Stream input, Stream output)
    {
        this.input = input;
        this.output = output;
    }

    public async Task RunAsync(Server server)
    {
        var buffer = new MemoryStream();
        var chunk = new byte[65536];
        while (true)
        {
            int n = await input.ReadAsync(chunk);
            if (n <= 0) break;
            buffer.Write(chunk, 0, n);
            while (TryTake(buffer, out var body))
            {
                JsonNode msg;
                try { msg = JsonNode.Parse(body); }
                catch (Exception e) { Log($"無法解析訊息：{e.Message}"); continue; }
                if (msg == null) continue;
                server.Dispatch(msg);
                if (server.Exited) return;
            }
        }
    }

    private static bool TryTake(MemoryStream ms, out string body)
    {
        body = null;
        var data = ms.GetBuffer();
        int len = (int)ms.Length;
        int headerEnd = -1;
        for (int i = 0; i + 3 < len; i++)
        {
            if (data[i] == '\r' && data[i + 1] == '\n' && data[i + 2] == '\r' && data[i + 3] == '\n') { headerEnd = i; break; }
        }
        if (headerEnd < 0) return false;
        var header = Encoding.ASCII.GetString(data, 0, headerEnd);
        int contentLength = -1;
        foreach (var line in header.Split("\r\n"))
        {
            var idx = line.IndexOf(':');
            if (idx > 0 && line[..idx].Trim().Equals("Content-Length", StringComparison.OrdinalIgnoreCase))
                contentLength = int.Parse(line[(idx + 1)..].Trim(), CultureInfo.InvariantCulture);
        }
        int start = headerEnd + 4;
        if (contentLength < 0)
        {
            Shift(ms, start);
            return false;
        }
        if (len < start + contentLength) return false;
        body = Encoding.UTF8.GetString(data, start, contentLength);
        Shift(ms, start + contentLength);
        return true;
    }

    private static void Shift(MemoryStream ms, int count)
    {
        var data = ms.GetBuffer();
        int rest = (int)ms.Length - count;
        Buffer.BlockCopy(data, count, data, 0, rest);
        ms.SetLength(rest);
        ms.Position = rest;
    }

    public async Task SendAsync(JsonObject msg)
    {
        msg["jsonrpc"] = "2.0";
        var bytes = Encoding.UTF8.GetBytes(msg.ToJsonString(new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        var header = Encoding.ASCII.GetBytes($"Content-Length: {bytes.Length}\r\n\r\n");
        await writeLock.WaitAsync();
        try
        {
            await output.WriteAsync(header);
            await output.WriteAsync(bytes);
            await output.FlushAsync();
        }
        finally { writeLock.Release(); }
    }

    public Task Reply(JsonNode id, JsonNode result) => SendAsync(new JsonObject { ["id"] = id?.DeepClone(), ["result"] = result });

    public Task ReplyError(JsonNode id, int code, string message) =>
        SendAsync(new JsonObject { ["id"] = id?.DeepClone(), ["error"] = new JsonObject { ["code"] = code, ["message"] = message } });

    public Task Notify(string method, JsonNode @params) => SendAsync(new JsonObject { ["method"] = method, ["params"] = @params });

    public Task Request(string method, JsonNode @params) =>
        SendAsync(new JsonObject { ["id"] = $"fvsr-{Interlocked.Increment(ref seq)}", ["method"] = method, ["params"] = @params });

    public static void Log(string text) => Console.Error.WriteLine(text);
}
