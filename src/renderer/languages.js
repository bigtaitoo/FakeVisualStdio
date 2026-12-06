// 副檔名 → Monaco 語言 id，以及檔案樹用的小標籤

const BY_EXT = {
  // .NET
  vb: 'vb', bas: 'vb', cls: 'vb', frm: 'vb',
  cs: 'csharp', csx: 'csharp',
  fs: 'fsharp', fsx: 'fsharp',
  cshtml: 'razor', vbhtml: 'razor', razor: 'razor',
  aspx: 'html', ascx: 'html', asax: 'html', master: 'html', asmx: 'html', ashx: 'html',
  // MSBuild / XML
  xml: 'xml', config: 'xml', resx: 'xml', settings: 'xml', xaml: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml',
  vbproj: 'xml', csproj: 'xml', fsproj: 'xml', vcxproj: 'xml', proj: 'xml', props: 'xml', targets: 'xml',
  nuspec: 'xml', manifest: 'xml', svg: 'xml', wsdl: 'xml', disco: 'xml', datasource: 'xml', rdlc: 'xml', pubxml: 'xml',
  // Java
  java: 'java', jsp: 'html', gradle: 'java', kt: 'kotlin', kts: 'kotlin', properties: 'ini',
  // JavaScript / Node.js
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
  json: 'json', jsonc: 'json', map: 'json',
  // PHP
  php: 'php', phtml: 'php', php3: 'php', php4: 'php', php5: 'php', inc: 'php',
  // Web
  html: 'html', htm: 'html', xhtml: 'html', css: 'css', scss: 'scss', less: 'less', vue: 'html',
  // 其他
  sql: 'sql', md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml',
  ini: 'ini', cfg: 'ini', conf: 'ini', editorconfig: 'ini', env: 'ini',
  bat: 'bat', cmd: 'bat', ps1: 'powershell', psm1: 'powershell', sh: 'shell', bash: 'shell', zsh: 'shell',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', c: 'c', h: 'cpp', cpp: 'cpp', hpp: 'cpp',
  dockerfile: 'dockerfile', graphql: 'graphql', txt: 'plaintext', log: 'plaintext', sln: 'plaintext',
};

const BY_NAME = {
  dockerfile: 'dockerfile',
  makefile: 'shell',
  '.gitignore': 'ini',
  '.gitattributes': 'ini',
  '.npmrc': 'ini',
  '.env': 'ini',
  'web.config': 'xml',
  'app.config': 'xml',
};

/** 編輯器語言選項（供狀態列與「選項 → 文字編輯器 → 副檔名」共用） */
export const EDITOR_EXPERIENCES = [
  { id: 'vb', label: 'Microsoft Visual Basic', shortLabel: 'Visual Basic' },
  { id: 'csharp', label: 'Microsoft Visual C#', shortLabel: 'C#' },
  { id: 'fsharp', label: 'F# 編輯器', shortLabel: 'F#' },
  { id: 'html', label: 'Web Form / HTML 編輯器', shortLabel: 'HTML' },
  { id: 'razor', label: 'Razor (ASP.NET Core) 編輯器', shortLabel: 'Razor (cshtml)' },
  { id: 'javascript', label: 'JavaScript 編輯器', shortLabel: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript 編輯器', shortLabel: 'TypeScript' },
  { id: 'json', label: 'JSON 編輯器', shortLabel: 'JSON' },
  { id: 'xml', label: 'XML (文字) 編輯器', shortLabel: 'XML' },
  { id: 'css', label: 'CSS 編輯器', shortLabel: 'CSS' },
  { id: 'scss', label: 'SCSS 編輯器', shortLabel: 'SCSS' },
  { id: 'less', label: 'LESS 編輯器', shortLabel: 'LESS' },
  { id: 'java', label: 'Java 編輯器', shortLabel: 'Java' },
  { id: 'kotlin', label: 'Kotlin 編輯器', shortLabel: 'Kotlin' },
  { id: 'php', label: 'PHP 編輯器', shortLabel: 'PHP' },
  { id: 'sql', label: 'SQL 編輯器', shortLabel: 'SQL' },
  { id: 'markdown', label: 'Markdown 編輯器', shortLabel: 'Markdown' },
  { id: 'yaml', label: 'YAML 編輯器', shortLabel: 'YAML' },
  { id: 'ini', label: 'INI / Properties 編輯器', shortLabel: 'INI / Properties' },
  { id: 'bat', label: 'Batch 編輯器', shortLabel: 'Batch' },
  { id: 'powershell', label: 'PowerShell 編輯器', shortLabel: 'PowerShell' },
  { id: 'shell', label: 'Shell 指令碼編輯器', shortLabel: 'Shell' },
  { id: 'python', label: 'Python 編輯器', shortLabel: 'Python' },
  { id: 'c', label: 'C 編輯器', shortLabel: 'C' },
  { id: 'cpp', label: 'C++ 編輯器', shortLabel: 'C++' },
  { id: 'dockerfile', label: 'Dockerfile 編輯器', shortLabel: 'Dockerfile' },
  { id: 'plaintext', label: '純文字編輯器', shortLabel: '純文字' },
];

const EXPERIENCE_BY_ID = new Map(EDITOR_EXPERIENCES.map((e) => [e.id, e]));

/** 使用者自訂的副檔名對應（從設定檔載入） */
let customByExt = {};
let customExtensionless = '';

/** 正規化副檔名（去掉空白與開頭的點、轉小寫；無效回傳空字串） */
export function normalizeExt(raw) {
  const s = String(raw || '').trim().replace(/^\.+/, '').toLowerCase();
  if (!s || /[\\/\s:*?"<>|]/.test(s)) return '';
  return s;
}

/** 更新自訂副檔名與無副檔名對應 */
export function setCustomLanguageMappings(fileExtensions = {}, extensionlessLanguage = '') {
  const next = {};
  if (fileExtensions && typeof fileExtensions === 'object') {
    for (const [k, v] of Object.entries(fileExtensions)) {
      const ext = normalizeExt(k);
      if (ext && typeof v === 'string' && v.trim()) next[ext] = v.trim();
    }
  }
  customByExt = next;
  customExtensionless = typeof extensionlessLanguage === 'string' ? extensionlessLanguage.trim() : '';
}

export function getCustomLanguageMappings() {
  return { fileExtensions: { ...customByExt }, extensionlessLanguage: customExtensionless };
}

export function experienceLabel(langId) {
  const item = EXPERIENCE_BY_ID.get(langId);
  return item ? item.label : langId;
}

export function shortLanguageLabel(langId) {
  const item = EXPERIENCE_BY_ID.get(langId);
  return item ? item.shortLabel : langId;
}

export function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function languageOf(fileName) {
  const lower = String(fileName || '').toLowerCase();
  const ext = extOf(lower);
  if (ext) {
    if (customByExt[ext]) return customByExt[ext];
    if (BY_NAME[lower]) return BY_NAME[lower];
    return BY_EXT[ext] || 'plaintext';
  }
  if (BY_NAME[lower]) return BY_NAME[lower];
  return customExtensionless || 'plaintext';
}

/** 檔案樹的類型小標籤：[文字, CSS 類別] */
const BADGES = {
  vb: ['VB', 'b-vb'], cs: ['C#', 'b-cs'], java: ['J', 'b-java'], php: ['php', 'b-php'],
  js: ['JS', 'b-js'], mjs: ['JS', 'b-js'], cjs: ['JS', 'b-js'], jsx: ['JS', 'b-js'],
  ts: ['TS', 'b-ts'], tsx: ['TS', 'b-ts'], json: ['{}', 'b-json'],
  sln: ['SLN', 'b-sln'], vbproj: ['VBP', 'b-vb'], csproj: ['CSP', 'b-cs'],
  xml: ['<>', 'b-xml'], config: ['<>', 'b-xml'], resx: ['<>', 'b-xml'], xaml: ['<>', 'b-xml'],
  html: ['<>', 'b-html'], htm: ['<>', 'b-html'], aspx: ['<>', 'b-html'], cshtml: ['<>', 'b-html'],
  css: ['#', 'b-css'], scss: ['#', 'b-css'], less: ['#', 'b-css'],
  sql: ['SQL', 'b-sql'], md: ['M↓', 'b-md'], gradle: ['G', 'b-java'],
};

const BADGE_BY_LANG = {
  vb: ['VB', 'b-vb'],
  csharp: ['C#', 'b-cs'],
  java: ['J', 'b-java'],
  php: ['php', 'b-php'],
  javascript: ['JS', 'b-js'],
  typescript: ['TS', 'b-ts'],
  json: ['{}', 'b-json'],
  xml: ['<>', 'b-xml'],
  html: ['<>', 'b-html'],
  razor: ['<>', 'b-html'],
  css: ['#', 'b-css'],
  scss: ['#', 'b-css'],
  less: ['#', 'b-css'],
  sql: ['SQL', 'b-sql'],
  markdown: ['M↓', 'b-md'],
};

export function badgeOf(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower === 'package.json') return ['npm', 'b-npm'];
  if (lower === 'composer.json') return ['cmp', 'b-php'];
  if (lower === 'pom.xml') return ['m', 'b-java'];
  const ext = extOf(lower);
  if (ext && customByExt[ext]) return BADGE_BY_LANG[customByExt[ext]] || null;
  if (ext && BADGES[ext]) return BADGES[ext];
  if (!ext && !BY_NAME[lower] && customExtensionless) return BADGE_BY_LANG[customExtensionless] || null;
  return null;
}
