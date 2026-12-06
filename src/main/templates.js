'use strict';
/**
 * 新增項目與新專案的範本
 * .NET 檔案：UTF-8（含 BOM）＋ CRLF，與 Visual Studio 新增的檔案相同
 */

/** 依專案語言提供的項目範本 */
const ITEM_TEMPLATES = [
  { id: 'vb.class', langs: ['vb'], label: '類別', ext: '.vb', name: 'Class1' },
  { id: 'vb.module', langs: ['vb'], label: '模組', ext: '.vb', name: 'Module1' },
  { id: 'vb.interface', langs: ['vb'], label: '介面', ext: '.vb', name: 'Interface1' },
  { id: 'vb.form', langs: ['vb'], label: 'Windows Form（含 Designer 與 resx）', ext: '.vb', name: 'Form1' },
  { id: 'vb.usercontrol', langs: ['vb'], label: '使用者控制項', ext: '.vb', name: 'UserControl1' },
  { id: 'cs.class', langs: ['csharp'], label: '類別', ext: '.cs', name: 'Class1' },
  { id: 'cs.interface', langs: ['csharp'], label: '介面', ext: '.cs', name: 'IInterface1' },
  { id: 'cs.enum', langs: ['csharp'], label: '列舉', ext: '.cs', name: 'Enum1' },
  { id: 'cs.form', langs: ['csharp'], label: 'Windows Form（含 Designer 與 resx）', ext: '.cs', name: 'Form1' },
  { id: 'java.class', langs: ['java'], label: '類別', ext: '.java', name: 'NewClass' },
  { id: 'java.interface', langs: ['java'], label: '介面', ext: '.java', name: 'NewInterface' },
  { id: 'java.enum', langs: ['java'], label: '列舉', ext: '.java', name: 'NewEnum' },
  { id: 'java.record', langs: ['java'], label: '記錄（record）', ext: '.java', name: 'NewRecord' },
  { id: 'web.aspx.vb', langs: ['web', 'vb'], label: 'Web Form（.aspx + .aspx.vb）', ext: '.aspx', name: 'WebForm1' },
  { id: 'web.aspx.cs', langs: ['web', 'csharp'], label: 'Web Form（.aspx + .aspx.cs）', ext: '.aspx', name: 'WebForm1' },
  { id: 'web.ashx', langs: ['web', 'vb', 'csharp'], label: '一般處理常式（.ashx）', ext: '.ashx', name: 'Handler1' },
  { id: 'js.file', langs: ['node', 'web', '*'], label: 'JavaScript 檔案', ext: '.js', name: 'script' },
  { id: 'js.module', langs: ['node'], label: 'Node.js 模組（CommonJS）', ext: '.js', name: 'module' },
  { id: 'js.router', langs: ['node'], label: 'Express 路由', ext: '.js', name: 'routes' },
  { id: 'php.file', langs: ['php', 'web', '*'], label: 'PHP 檔案', ext: '.php', name: 'index' },
  { id: 'php.class', langs: ['php'], label: 'PHP 類別', ext: '.php', name: 'NewClass' },
  { id: 'html', langs: ['*'], label: 'HTML 網頁', ext: '.html', name: 'index' },
  { id: 'css', langs: ['*'], label: 'CSS 樣式表', ext: '.css', name: 'style' },
  { id: 'json', langs: ['*'], label: 'JSON 檔案', ext: '.json', name: 'data' },
  { id: 'xml', langs: ['*'], label: 'XML 檔案', ext: '.xml', name: 'XMLFile1' },
  { id: 'sql', langs: ['*'], label: 'SQL 指令碼', ext: '.sql', name: 'Script1' },
  { id: 'config', langs: ['vb', 'csharp'], label: '應用程式組態檔（App.config）', ext: '.config', name: 'App', fixedName: 'App.config' },
  { id: 'editorconfig', langs: ['*'], label: 'EditorConfig（.editorconfig）', ext: '', name: '.editorconfig', fixedName: '.editorconfig' },
  { id: 'text', langs: ['*'], label: '文字檔', ext: '.txt', name: 'TextFile1' },
  { id: 'md', langs: ['*'], label: 'Markdown', ext: '.md', name: 'README' },
  { id: 'empty', langs: ['*'], label: '空白檔案（自訂副檔名）', ext: '', name: '' },
];

function templatesFor(lang) {
  const own = ITEM_TEMPLATES.filter((t) => t.langs.includes(lang));
  const common = ITEM_TEMPLATES.filter((t) => t.langs.includes('*') && !own.includes(t));
  return [...own, ...common].map(({ id, label, ext, name, fixedName }) => ({ id, label, ext, name, fixedName }));
}

const RESX = `<?xml version="1.0" encoding="utf-8"?>
<root>
  <resheader name="resmimetype">
    <value>text/microsoft-resx</value>
  </resheader>
  <resheader name="version">
    <value>2.0</value>
  </resheader>
  <resheader name="reader">
    <value>System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>
  </resheader>
  <resheader name="writer">
    <value>System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>
  </resheader>
</root>
`;

function vbDesigner(name, base) {
  return `<Global.Microsoft.VisualBasic.CompilerServices.DesignerGenerated()> _
Partial Class ${name}
    Inherits ${base}

    '${base === 'System.Windows.Forms.Form' ? 'Form' : 'UserControl'} 覆寫 Dispose 以清除元件清單。
    <System.Diagnostics.DebuggerNonUserCode()> _
    Protected Overrides Sub Dispose(ByVal disposing As Boolean)
        Try
            If disposing AndAlso components IsNot Nothing Then
                components.Dispose()
            End If
        Finally
            MyBase.Dispose(disposing)
        End Try
    End Sub

    '為 Windows Form 設計工具的必要項
    Private components As System.ComponentModel.IContainer

    '注意: 以下為 Windows Form 設計工具所需的程序
    '可以使用 Windows Form 設計工具進行修改。
    '請勿使用程式碼編輯器進行修改。
    <System.Diagnostics.DebuggerStepThrough()> _
    Private Sub InitializeComponent()
        components = New System.ComponentModel.Container()
        Me.AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font
${base === 'System.Windows.Forms.Form' ? `        Me.ClientSize = New System.Drawing.Size(800, 450)\n        Me.Text = "${name}"\n` : ''}    End Sub

End Class
`;
}

function csDesigner(ns, name) {
  return `namespace ${ns}
{
    partial class ${name}
    {
        /// <summary>
        /// 設計工具所需的變數。
        /// </summary>
        private System.ComponentModel.IContainer components = null;

        /// <summary>
        /// 清除任何使用中的資源。
        /// </summary>
        /// <param name="disposing">如果應該處置受控資源則為 true，否則為 false。</param>
        protected override void Dispose(bool disposing)
        {
            if (disposing && (components != null))
            {
                components.Dispose();
            }
            base.Dispose(disposing);
        }

        #region Windows Form 設計工具產生的程式碼

        /// <summary>
        /// 此為設計工具支援所需的方法 - 請勿使用程式碼編輯器修改
        /// 這個方法的內容。
        /// </summary>
        private void InitializeComponent()
        {
            this.components = new System.ComponentModel.Container();
            this.AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font;
            this.ClientSize = new System.Drawing.Size(800, 450);
            this.Text = "${name}";
        }

        #endregion
    }
}
`;
}

const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

/**
 * 產生項目檔案
 * @param {string} id 範本 id
 * @param {{name:string, namespace?:string, pkg?:string}} o name 不含副檔名（empty 範本則為完整檔名）
 * @returns {Array<{name:string, content:string, bom:boolean, item?:{type:string, meta?:object}, main?:boolean}>}
 */
function renderItem(id, o) {
  const n = o.name;
  const ns = o.namespace || 'App';
  const pkgLine = o.pkg ? `package ${o.pkg};\n\n` : '';
  const net = (name, content, item, main = false) => ({ name, content: crlf(content), bom: true, item, main });
  const plain = (name, content) => ({ name, content, bom: false, main: true });
  switch (id) {
    case 'vb.class':
      return [net(`${n}.vb`, `Public Class ${n}\n\nEnd Class\n`, { type: 'Compile' }, true)];
    case 'vb.module':
      return [net(`${n}.vb`, `Module ${n}\n\nEnd Module\n`, { type: 'Compile' }, true)];
    case 'vb.interface':
      return [net(`${n}.vb`, `Public Interface ${n}\n\nEnd Interface\n`, { type: 'Compile' }, true)];
    case 'vb.form':
    case 'vb.usercontrol': {
      const isForm = id === 'vb.form';
      const base = isForm ? 'System.Windows.Forms.Form' : 'System.Windows.Forms.UserControl';
      return [
        net(`${n}.vb`, `Public Class ${n}\n\nEnd Class\n`, { type: 'Compile', meta: { SubType: isForm ? 'Form' : 'UserControl' } }, true),
        net(`${n}.Designer.vb`, vbDesigner(n, base), { type: 'Compile', meta: { DependentUpon: `${n}.vb` } }),
        net(`${n}.resx`, RESX, { type: 'EmbeddedResource', meta: { DependentUpon: `${n}.vb` } }),
      ];
    }
    case 'cs.class':
      return [net(`${n}.cs`, `using System;\nusing System.Collections.Generic;\nusing System.Linq;\nusing System.Text;\n\nnamespace ${ns}\n{\n    internal class ${n}\n    {\n    }\n}\n`, { type: 'Compile' }, true)];
    case 'cs.interface':
      return [net(`${n}.cs`, `namespace ${ns}\n{\n    internal interface ${n}\n    {\n    }\n}\n`, { type: 'Compile' }, true)];
    case 'cs.enum':
      return [net(`${n}.cs`, `namespace ${ns}\n{\n    internal enum ${n}\n    {\n    }\n}\n`, { type: 'Compile' }, true)];
    case 'cs.form':
      return [
        net(`${n}.cs`, `using System;\nusing System.Windows.Forms;\n\nnamespace ${ns}\n{\n    public partial class ${n} : Form\n    {\n        public ${n}()\n        {\n            InitializeComponent();\n        }\n    }\n}\n`, { type: 'Compile', meta: { SubType: 'Form' } }, true),
        net(`${n}.Designer.cs`, csDesigner(ns, n), { type: 'Compile', meta: { DependentUpon: `${n}.cs` } }),
        net(`${n}.resx`, RESX, { type: 'EmbeddedResource', meta: { DependentUpon: `${n}.cs` } }),
      ];
    case 'java.class':
      return [plain(`${n}.java`, `${pkgLine}public class ${n} {\n\n}\n`)];
    case 'java.interface':
      return [plain(`${n}.java`, `${pkgLine}public interface ${n} {\n\n}\n`)];
    case 'java.enum':
      return [plain(`${n}.java`, `${pkgLine}public enum ${n} {\n\n}\n`)];
    case 'java.record':
      return [plain(`${n}.java`, `${pkgLine}public record ${n}() {\n\n}\n`)];
    case 'web.aspx.vb':
      return [
        net(`${n}.aspx`, `<%@ Page Language="VB" AutoEventWireup="false" CodeFile="${n}.aspx.vb" Inherits="${n}" %>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml">\n<head runat="server">\n    <meta charset="utf-8" />\n    <title>${n}</title>\n</head>\n<body>\n    <form id="form1" runat="server">\n        <div>\n        </div>\n    </form>\n</body>\n</html>\n`, { type: 'Content' }, true),
        net(`${n}.aspx.vb`, `Partial Class ${n}\n    Inherits System.Web.UI.Page\n\n    Protected Sub Page_Load(ByVal sender As Object, ByVal e As System.EventArgs) Handles Me.Load\n\n    End Sub\nEnd Class\n`, { type: 'Compile', meta: { DependentUpon: `${n}.aspx` } }),
      ];
    case 'web.aspx.cs':
      return [
        net(`${n}.aspx`, `<%@ Page Language="C#" AutoEventWireup="true" CodeFile="${n}.aspx.cs" Inherits="${n}" %>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml">\n<head runat="server">\n    <meta charset="utf-8" />\n    <title>${n}</title>\n</head>\n<body>\n    <form id="form1" runat="server">\n        <div>\n        </div>\n    </form>\n</body>\n</html>\n`, { type: 'Content' }, true),
        net(`${n}.aspx.cs`, `using System;\nusing System.Web.UI;\n\npublic partial class ${n} : Page\n{\n    protected void Page_Load(object sender, EventArgs e)\n    {\n    }\n}\n`, { type: 'Compile', meta: { DependentUpon: `${n}.aspx` } }),
      ];
    case 'web.ashx':
      return [
        net(`${n}.ashx`, `<%@ WebHandler Language="C#" Class="${n}" %>\n\nusing System;\nusing System.Web;\n\npublic class ${n} : IHttpHandler\n{\n    public void ProcessRequest(HttpContext context)\n    {\n        context.Response.ContentType = "text/plain";\n        context.Response.Write("Hello World");\n    }\n\n    public bool IsReusable => false;\n}\n`, { type: 'Content' }, true),
      ];
    case 'js.file':
      return [plain(`${n}.js`, '')];
    case 'js.module':
      return [plain(`${n}.js`, `'use strict';\n\nmodule.exports = {};\n`)];
    case 'js.router':
      return [plain(`${n}.js`, `'use strict';\n\nconst express = require('express');\nconst router = express.Router();\n\nrouter.get('/', (req, res) => {\n  res.json({ ok: true });\n});\n\nmodule.exports = router;\n`)];
    case 'php.file':
      return [plain(`${n}.php`, '<?php\n\n')];
    case 'php.class':
      return [plain(`${n}.php`, `<?php\n${o.namespace ? `\nnamespace ${o.namespace};\n` : ''}\nclass ${n}\n{\n    public function __construct()\n    {\n    }\n}\n`)];
    case 'html':
      return [plain(`${n}.html`, `<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n  <meta charset="UTF-8">\n  <title>${n}</title>\n</head>\n<body>\n\n</body>\n</html>\n`)];
    case 'css':
      return [plain(`${n}.css`, '')];
    case 'json':
      return [plain(`${n}.json`, '{\n}\n')];
    case 'xml':
      return [plain(`${n}.xml`, '<?xml version="1.0" encoding="utf-8"?>\n')];
    case 'sql':
      return [plain(`${n}.sql`, '')];
    case 'config':
      return [net('App.config', '<?xml version="1.0" encoding="utf-8" ?>\n<configuration>\n</configuration>\n', { type: 'None' }, true)];
    case 'editorconfig':
      return [plain('.editorconfig', `# EditorConfig 設定（Visual Studio / FakeVisualStudio）\nroot = true\n\n[*]\ncharset = utf-8\nindent_style = space\nindent_size = 4\nend_of_line = crlf\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n\n[*.{js,ts,json,css,html,md}]\nindent_size = 2\n`)];
    case 'text':
      return [plain(`${n}.txt`, '')];
    case 'md':
      return [plain(`${n}.md`, `# ${n}\n`)];
    case 'empty':
      return [plain(n, '')];
    default:
      throw new Error(`沒有這個範本：${id}`);
  }
}

// ------------------------------------------------------------------ 新專案（SDK 型）

const PROJECT_TEMPLATES = [
  { id: 'classlib', label: '類別庫' },
  { id: 'console', label: '主控台應用程式' },
  { id: 'winforms', label: 'Windows Forms 應用程式' },
];

/**
 * @param {{lang:'vb'|'csharp', kind:string, name:string, framework:string}} o
 * @returns {{projectFile:string, files:Array<{name:string, content:string, bom:boolean}>}}
 */
function renderProject(o) {
  const vb = o.lang === 'vb';
  const ext = vb ? '.vbproj' : '.csproj';
  const ns = o.name.replace(/[^\w.]/g, '_');
  const fw = o.kind === 'winforms' ? `${o.framework}-windows` : o.framework;
  const props = [`    <TargetFramework>${fw}</TargetFramework>`, `    <RootNamespace>${ns}</RootNamespace>`];
  if (o.kind === 'console') props.unshift('    <OutputType>Exe</OutputType>');
  if (o.kind === 'winforms') {
    props.unshift('    <OutputType>WinExe</OutputType>');
    props.push('    <UseWindowsForms>true</UseWindowsForms>');
    if (vb) props.push('    <StartupObject>Sub Main</StartupObject>', '    <MyType>WindowsForms</MyType>');
  }
  if (!vb) props.push('    <ImplicitUsings>enable</ImplicitUsings>', '    <Nullable>enable</Nullable>');
  let proj = `<Project Sdk="Microsoft.NET.Sdk">\n\n  <PropertyGroup>\n${props.join('\n')}\n  </PropertyGroup>\n`;
  if (vb && o.kind === 'winforms') {
    proj += '\n  <ItemGroup>\n    <Import Include="System.Data" />\n    <Import Include="System.Drawing" />\n    <Import Include="System.Windows.Forms" />\n  </ItemGroup>\n';
  }
  proj += '\n</Project>\n';

  const files = [];
  const add = (name, content) => files.push({ name, content: crlf(content), bom: true });
  if (vb) {
    if (o.kind === 'classlib') add('Class1.vb', 'Public Class Class1\n\nEnd Class\n');
    if (o.kind === 'console') add('Program.vb', 'Imports System\n\nModule Program\n    Sub Main(args As String())\n        Console.WriteLine("Hello World!")\n    End Sub\nEnd Module\n');
    if (o.kind === 'winforms') {
      add('Program.vb', 'Friend Module Program\n\n    <STAThread()>\n    Friend Sub Main(args As String())\n        Application.SetHighDpiMode(HighDpiMode.SystemAware)\n        Application.EnableVisualStyles()\n        Application.SetCompatibleTextRenderingDefault(False)\n        Application.Run(New Form1)\n    End Sub\n\nEnd Module\n');
      for (const f of renderItem('vb.form', { name: 'Form1' })) files.push({ name: f.name, content: f.content, bom: true });
    }
  } else {
    if (o.kind === 'classlib') add('Class1.cs', `namespace ${ns};\n\npublic class Class1\n{\n\n}\n`);
    if (o.kind === 'console') add('Program.cs', '// 請參閱 https://aka.ms/new-console-template 以取得詳細資訊\nConsole.WriteLine("Hello, World!");\n');
    if (o.kind === 'winforms') {
      add('Program.cs', `namespace ${ns}\n{\n    internal static class Program\n    {\n        [STAThread]\n        static void Main()\n        {\n            ApplicationConfiguration.Initialize();\n            Application.Run(new Form1());\n        }\n    }\n}\n`);
      for (const f of renderItem('cs.form', { name: 'Form1', namespace: ns })) files.push({ name: f.name, content: f.content, bom: true });
    }
  }
  return { projectFile: `${o.name}${ext}`, projectContent: crlf(proj), files };
}

module.exports = { ITEM_TEMPLATES, templatesFor, renderItem, PROJECT_TEMPLATES, renderProject };
