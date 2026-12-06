// 關鍵字與程式片段自動完成，以及 VB.NET 按 Enter 自動補上 End 區塊
import * as monaco from 'monaco-editor';

const KW = {
  vb: 'AddHandler AddressOf Alias And AndAlso As Boolean ByRef Byte ByVal Call Case Catch CBool CByte CChar CDate CDbl CDec Char CInt Class CLng CObj Const Continue CShort CSng CStr CType Date Decimal Declare Default Delegate Dim DirectCast Do Double Each Else ElseIf End Enum Erase Error Event Exit False Finally For Friend Function Get GetType Global GoTo Handles If Implements Imports In Inherits Integer Interface Is IsNot Let Lib Like Long Loop Me Mod Module MustInherit MustOverride MyBase MyClass Namespace Narrowing New Next Not Nothing NotInheritable NotOverridable Object Of On Operator Option Optional Or OrElse Overloads Overridable Overrides ParamArray Partial Private Property Protected Public RaiseEvent ReadOnly ReDim RemoveHandler Resume Return SByte Select Set Shadows Shared Short Single Static Step Stop String Structure Sub SyncLock Then Throw To True Try TryCast TypeOf UInteger ULong UShort Using When While Widening With WithEvents WriteOnly Xor Async Await Iterator Yield NameOf',
  csharp: 'abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in init int interface internal is lock long namespace new null object operator out override params partial private protected public readonly record ref required return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile when where while yield nameof dynamic',
  java: 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new null package private protected public record return short static strictfp super switch synchronized this throw throws transient true false try var void volatile while yield sealed permits',
  php: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield true false self parent __construct __destruct __get __set __toString',
};

const SNIPPETS = {
  vb: [
    ['Sub', 'Sub 程序', '${1:Public} Sub ${2:Name}(${3})\n\t$0\nEnd Sub'],
    ['Function', 'Function 函式', '${1:Public} Function ${2:Name}(${3}) As ${4:Object}\n\t$0\n\tReturn ${5:Nothing}\nEnd Function'],
    ['Property', '屬性（含 Get / Set）', 'Private _${1:name} As ${2:String}\nPublic Property ${3:Name} As ${2:String}\n\tGet\n\t\tReturn _${1:name}\n\tEnd Get\n\tSet(value As ${2:String})\n\t\t_${1:name} = value\n\tEnd Set\nEnd Property'],
    ['Class', 'Class 類別', 'Public Class ${1:Name}\n\t$0\nEnd Class'],
    ['Module', 'Module 模組', 'Module ${1:Name}\n\t$0\nEnd Module'],
    ['If', 'If … End If', 'If ${1:condition} Then\n\t$0\nEnd If'],
    ['IfElse', 'If … Else … End If', 'If ${1:condition} Then\n\t$2\nElse\n\t$0\nEnd If'],
    ['For', 'For … Next', 'For ${1:i} As Integer = ${2:0} To ${3:10}\n\t$0\nNext'],
    ['ForEach', 'For Each … Next', 'For Each ${1:item} As ${2:Object} In ${3:collection}\n\t$0\nNext'],
    ['While', 'While … End While', 'While ${1:condition}\n\t$0\nEnd While'],
    ['DoLoop', 'Do While … Loop', 'Do While ${1:condition}\n\t$0\nLoop'],
    ['Select', 'Select Case', 'Select Case ${1:value}\n\tCase ${2:1}\n\t\t$0\n\tCase Else\n\nEnd Select'],
    ['Try', 'Try … Catch', 'Try\n\t$0\nCatch ex As Exception\n\tMsgBox(ex.Message)\nEnd Try'],
    ['Using', 'Using … End Using', 'Using ${1:obj} As New ${2:Type}(${3})\n\t$0\nEnd Using'],
    ['With', 'With … End With', 'With ${1:obj}\n\t$0\nEnd With'],
    ['SqlQuery', 'SQL 查詢（SqlConnection + SqlDataReader）', 'Using conn As New SqlConnection(${1:connStr})\n\tconn.Open()\n\tUsing cmd As New SqlCommand("${2:SELECT * FROM table WHERE id = @id}", conn)\n\t\tcmd.Parameters.AddWithValue("@id", ${3:id})\n\t\tUsing rd As SqlDataReader = cmd.ExecuteReader()\n\t\t\tWhile rd.Read()\n\t\t\t\t$0\n\t\t\tEnd While\n\t\tEnd Using\n\tEnd Using\nEnd Using'],
    ['SqlExec', 'SQL 執行（ExecuteNonQuery）', 'Using conn As New SqlConnection(${1:connStr})\n\tconn.Open()\n\tUsing cmd As New SqlCommand("${2:UPDATE table SET col = @val WHERE id = @id}", conn)\n\t\tcmd.Parameters.AddWithValue("@val", ${3:val})\n\t\tcmd.Parameters.AddWithValue("@id", ${4:id})\n\t\tcmd.ExecuteNonQuery()\n\tEnd Using\nEnd Using'],
    ['MsgBox', 'MsgBox', 'MsgBox("${1}")'],
  ],
  csharp: [
    ['class', 'class 類別', 'public class ${1:Name}\n{\n\t$0\n}'],
    ['ctor', '建構函式', 'public ${1:ClassName}(${2})\n{\n\t$0\n}'],
    ['prop', '自動屬性', 'public ${1:int} ${2:Name} { get; set; }'],
    ['propfull', '屬性（含欄位）', 'private ${1:int} _${2:name};\npublic ${1:int} ${3:Name}\n{\n\tget => _${2:name};\n\tset => _${2:name} = value;\n}'],
    ['method', '方法', 'public ${1:void} ${2:Name}(${3})\n{\n\t$0\n}'],
    ['async', 'async 方法', 'public async Task${1:<int>} ${2:NameAsync}(${3})\n{\n\t$0\n}'],
    ['if', 'if', 'if (${1:condition})\n{\n\t$0\n}'],
    ['else', 'else', 'else\n{\n\t$0\n}'],
    ['for', 'for', 'for (int ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++)\n{\n\t$0\n}'],
    ['foreach', 'foreach', 'foreach (var ${1:item} in ${2:collection})\n{\n\t$0\n}'],
    ['while', 'while', 'while (${1:condition})\n{\n\t$0\n}'],
    ['switch', 'switch', 'switch (${1:value})\n{\n\tcase ${2:1}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}'],
    ['try', 'try … catch', 'try\n{\n\t$0\n}\ncatch (Exception ex)\n{\n\tthrow;\n}'],
    ['using', 'using', 'using (var ${1:obj} = new ${2:Type}(${3}))\n{\n\t$0\n}'],
    ['cw', 'Console.WriteLine', 'Console.WriteLine(${1});'],
    ['sqlquery', 'SQL 查詢（SqlConnection + SqlDataReader）', 'using (var conn = new SqlConnection(${1:connStr}))\n{\n\tconn.Open();\n\tusing (var cmd = new SqlCommand("${2:SELECT * FROM table WHERE id = @id}", conn))\n\t{\n\t\tcmd.Parameters.AddWithValue("@id", ${3:id});\n\t\tusing (var rd = cmd.ExecuteReader())\n\t\t{\n\t\t\twhile (rd.Read())\n\t\t\t{\n\t\t\t\t$0\n\t\t\t}\n\t\t}\n\t}\n}'],
  ],
  java: [
    ['class', 'class 類別', 'public class ${1:Name} {\n\t$0\n}'],
    ['main', 'public static void main', 'public static void main(String[] args) {\n\t$0\n}'],
    ['sout', 'System.out.println', 'System.out.println(${1});'],
    ['method', '方法', 'public ${1:void} ${2:name}(${3}) {\n\t$0\n}'],
    ['if', 'if', 'if (${1:condition}) {\n\t$0\n}'],
    ['fori', 'for', 'for (int ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++) {\n\t$0\n}'],
    ['foreach', 'for each', 'for (${1:String} ${2:item} : ${3:items}) {\n\t$0\n}'],
    ['while', 'while', 'while (${1:condition}) {\n\t$0\n}'],
    ['try', 'try … catch', 'try {\n\t$0\n} catch (${1:Exception} e) {\n\te.printStackTrace();\n}'],
    ['jdbc', 'JDBC 查詢', 'try (Connection conn = DriverManager.getConnection(${1:url}, ${2:user}, ${3:password});\n     PreparedStatement ps = conn.prepareStatement("${4:SELECT * FROM table WHERE id = ?}")) {\n\tps.setInt(1, ${5:id});\n\ttry (ResultSet rs = ps.executeQuery()) {\n\t\twhile (rs.next()) {\n\t\t\t$0\n\t\t}\n\t}\n}'],
  ],
  php: [
    ['function', 'function', 'function ${1:name}(${2}) {\n\t$0\n}'],
    ['class', 'class 類別', 'class ${1:Name}\n{\n\tpublic function __construct(${2})\n\t{\n\t\t$0\n\t}\n}'],
    ['method', '方法', 'public function ${1:name}(${2})\n{\n\t$0\n}'],
    ['if', 'if', 'if (${1:condition}) {\n\t$0\n}'],
    ['foreach', 'foreach', 'foreach (\\$${1:items} as \\$${2:item}) {\n\t$0\n}'],
    ['for', 'for', 'for (\\$${1:i} = 0; \\$${1:i} < ${2:count}; \\$${1:i}++) {\n\t$0\n}'],
    ['try', 'try … catch', 'try {\n\t$0\n} catch (Exception \\$e) {\n\techo \\$e->getMessage();\n}'],
    ['pdo', 'PDO 查詢', '\\$stmt = \\$${1:pdo}->prepare("${2:SELECT * FROM table WHERE id = ?}");\n\\$stmt->execute([${3:\\$id}]);\nwhile (\\$row = \\$stmt->fetch(PDO::FETCH_ASSOC)) {\n\t$0\n}'],
    ['echo', 'echo', 'echo ${1};'],
  ],
};

export function registerCompletions() {
  for (const lang of Object.keys(KW)) {
    const keywords = KW[lang].split(/\s+/);
    const snippets = SNIPPETS[lang] || [];
    monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        // 在註解或字串裡不提供（粗略判斷）
        const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
        if (lang === 'vb' ? /'/.test(before.replace(/"[^"]*"/g, '')) : /\/\/|#/.test(before.replace(/"[^"]*"|'[^']*'/g, '').replace(/\$\w*/g, ''))) {
          if (lang !== 'php' || /\/\//.test(before)) return { suggestions: [] };
        }
        const suggestions = keywords.map((k) => ({
          label: k,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: k,
          range,
          sortText: '9' + k,
        }));
        for (const [label, detail, body] of snippets) {
          suggestions.push({
            label,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail,
            documentation: { value: '```\n' + body.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d/g, '').replace(/\\\$/g, '$') + '\n```' },
            insertText: body,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '5' + label,
          });
        }
        return { suggestions };
      },
    });
  }
}

// ------------------------------------------------------------------ VB.NET 自動補 End

const VB_MODS = '(?:(?:Public|Private|Protected|Friend|Shared|Overrides|Overridable|NotOverridable|MustInherit|NotInheritable|Partial|Async|Shadows|Overloads|Static|ReadOnly|WriteOnly|Default|Iterator|Widening|Narrowing)\\s+)*';
// end：要補上的結尾；closers：下方同層已有這些開頭的行，就表示區塊已經結束
const VB_RULES = [
  { re: new RegExp(`^${VB_MODS}(Sub|Function|Operator)\\s+[\\w\\[\\]]+.*$`, 'i'), end: (m) => `End ${cap(m[1])}`, closers: (m) => [`End ${m[1]}`], member: true },
  { re: new RegExp(`^${VB_MODS}(Class|Module|Structure|Interface|Enum)\\s+\\w+.*$`, 'i'), end: (m) => `End ${cap(m[1])}`, closers: (m) => [`End ${m[1]}`] },
  { re: /^Namespace\s+[\w.]+\s*$/i, end: () => 'End Namespace', closers: () => ['End Namespace'] },
  { re: /^If\b.*\bThen\s*$/i, end: () => 'End If', closers: () => ['End If', 'Else', 'ElseIf'] },
  { re: /^(ElseIf\b.*\bThen|Else)\s*$/i, end: null },
  { re: /^For\s+Each\b.*$/i, end: () => 'Next', closers: () => ['Next'] },
  { re: /^For\b.*\bTo\b.*$/i, end: () => 'Next', closers: () => ['Next'] },
  { re: /^While\b.+$/i, end: () => 'End While', closers: () => ['End While'] },
  { re: /^Do(\s+(While|Until)\b.*)?$/i, end: () => 'Loop', closers: () => ['Loop'] },
  { re: /^Select\s+Case\b.+$/i, end: () => 'End Select', closers: () => ['End Select', 'Case'] },
  { re: /^Case\b.*$/i, end: null },
  { re: /^Try\s*$/i, end: () => 'Catch ex As Exception\n\nEnd Try', closers: () => ['Catch', 'Finally', 'End Try'] },
  { re: /^(Catch\b.*|Finally)$/i, end: null },
  { re: /^Using\b.+$/i, end: () => 'End Using', closers: () => ['End Using'] },
  { re: /^With\b.+$/i, end: () => 'End With', closers: () => ['End With'] },
  { re: /^SyncLock\b.+$/i, end: () => 'End SyncLock', closers: () => ['End SyncLock'] },
  { re: /^(?:(?:Public|Private|Protected|Friend)\s+)?Get\s*$/i, end: () => 'End Get', closers: () => ['End Get'] },
  { re: /^(?:(?:Public|Private|Protected|Friend)\s+)?Set(\s*\(.*\))?\s*$/i, end: () => 'End Set', closers: () => ['End Set'] },
];
const cap = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase();
const indentOf = (s) => s.match(/^[ \t]*/)[0];

function stripVb(line) {
  return line.replace(/"([^"]|"")*"/g, '""').replace(/'.*$/, '').replace(/\s+_\s*$/, '').trim();
}

/** 在 Interface 裡的 Sub / Function 只是宣告，不需要 End */
function insideInterface(model, lineNumber, indent) {
  for (let l = lineNumber - 1; l >= 1; l--) {
    const t = model.getLineContent(l);
    if (!t.trim()) continue;
    const ind = indentOf(t);
    if (ind.length < indent.length) {
      return new RegExp(`^${VB_MODS}Interface\\b`, 'i').test(stripVb(t));
    }
  }
  return false;
}

export function attachVbAutoEnd(editor) {
  editor.onDidChangeModelContent((e) => {
    const model = editor.getModel();
    if (!model || model.getLanguageId() !== 'vb') return;
    if (e.isUndoing || e.isRedoing || e.isFlush || e.changes.length !== 1) return;
    const ch = e.changes[0];
    if (ch.rangeLength !== 0 || !/^\r?\n[ \t]*$/.test(ch.text)) return;
    const openerLine = ch.range.startLineNumber;
    const raw = model.getLineContent(openerLine);
    const code = stripVb(raw);
    if (!code || /\bMustOverride\b|^Declare\b|^Delegate\b|\bEnd\s+(Sub|Function)\s*$/i.test(code)) return;
    if (/^Private\s+Declare\b|^Public\s+Declare\b/i.test(code)) return;
    const rule = VB_RULES.find((r) => r.re.test(code));
    if (!rule) return;
    const m = code.match(rule.re);
    const indent = indentOf(raw);
    if (rule.member && insideInterface(model, openerLine, indent)) return;

    // 下方第一個非空白行：同層且是對應的結尾 → 區塊已結束，只縮排不補 End
    const curLine = openerLine + 1;
    let closed = !rule.end;
    if (rule.end) {
      const closers = rule.closers(m).map((c) => c.toLowerCase());
      for (let l = curLine + 1; l <= model.getLineCount(); l++) {
        const t = model.getLineContent(l);
        if (!t.trim()) continue;
        const ind = indentOf(t);
        const tt = stripVb(t).toLowerCase().replace(/\s+/g, ' ');
        if (ind.length > indent.length) closed = true; // 區塊已有內容
        else if (ind.length === indent.length && closers.some((c) => tt === c || tt.startsWith(c + ' ') || tt.startsWith(c + "'"))) closed = true;
        break;
      }
    }

    const opts = model.getOptions();
    const unit = opts.insertSpaces ? ' '.repeat(opts.indentSize || opts.tabSize) : '\t';
    const eol = model.getEOL();
    const curText = model.getLineContent(curLine);
    const body = indent + unit + curText.trimStart();
    const text = closed ? body : body + eol + rule.end(m).split('\n').map((x) => (x ? indent + x : indent + unit)).join(eol);
    setTimeout(() => {
      if (editor.getModel() !== model) return;
      editor.executeEdits('vb-auto-end', [{ range: new monaco.Range(curLine, 1, curLine, curText.length + 1), text }], [
        new monaco.Selection(curLine, body.length + 1, curLine, body.length + 1),
      ]);
    });
  });
}
