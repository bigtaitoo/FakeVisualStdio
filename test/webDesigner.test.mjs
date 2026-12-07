import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isWebDesignable,
  isAspxFile,
  workspaceAssetUrl,
  rewriteAssetUrl,
  transformWebMarkup,
} from '../src/shared/webDesignerTransform.mjs';
import { inspectElementAt, computeElementPatch } from '../src/shared/webDesignerEdit.mjs';

test('辨識支援 WebUI 設計器的副檔名', () => {
  assert.equal(isWebDesignable('/app/index.html'), true);
  assert.equal(isWebDesignable('C:\\Site\\Default.aspx'), true);
  assert.equal(isWebDesignable('C:\\Site\\Header.ascx'), true);
  assert.equal(isWebDesignable('C:\\Site\\Site.master'), true);
  assert.equal(isWebDesignable('/app/Main.vb'), false);
  assert.equal(isAspxFile('/app/Order.aspx'), true);
  assert.equal(isAspxFile('/app/index.html'), false);
});

test('workspaceAssetUrl 與 rewriteAssetUrl 正確處理 macOS、Windows 與 ~/ 路徑', () => {
  const macUrl = workspaceAssetUrl('/workspace/my site');
  assert.equal(macUrl, 'app://fvs/__ws__/workspace/my%20site');

  const winUrl = workspaceAssetUrl('C:\\Projects\\WebDemo');
  assert.equal(winUrl, 'app://fvs/__ws__/C:/Projects/WebDemo');

  assert.equal(rewriteAssetUrl('~/css/site.css', macUrl), 'app://fvs/__ws__/workspace/my%20site/css/site.css');
  assert.equal(rewriteAssetUrl('/images/logo.png', winUrl), 'app://fvs/__ws__/C:/Projects/WebDemo/images/logo.png');
  assert.equal(rewriteAssetUrl('#section-1', macUrl), '#section-1');
});

test('transformWebMarkup 模擬渲染 ASP.NET 控制項、載入專案 CSS 並注入精準行號與偏移', () => {
  const aspx = `<%@ Page Language="VB" AutoEventWireup="false" CodeFile="Order.aspx.vb" Inherits="Order" %>
<!DOCTYPE html>
<html>
<head runat="server">
  <link rel="stylesheet" href="~/css/main.css" />
  <style>.hero { background: url('~/img/bg.png'); }</style>
</head>
<body>
  <form id="form1" runat="server">
    <h1 id="title">訂單查詢</h1>
    <asp:Label ID="lblOrder" runat="server" Text="訂單編號" CssClass="lbl" />
    <asp:TextBox ID="txtOrder" runat="server" Placeholder="輸入單號" Width="200px" />
    <asp:DropDownList ID="ddlStatus" runat="server">
      <asp:ListItem Text="全部" Value="" Selected="True" />
      <asp:ListItem Text="已出貨" Value="SHIPPED" />
    </asp:DropDownList>
    <asp:Button ID="btnSearch" runat="server" Text="查詢" CssClass="btn-primary" />
    <asp:GridView ID="gvOrders" runat="server">
      <Columns>
        <asp:BoundField DataField="OrderNo" HeaderText="單號" />
        <asp:BoundField DataField="Customer" HeaderText="客戶" />
      </Columns>
    </asp:GridView>
  </form>
</body>
</html>`;

  const { html, stats } = transformWebMarkup(aspx, {
    filePath: '/workspace/WebDemo/Pages/Order.aspx',
    siteRoot: '/workspace/WebDemo',
    showOutlines: true,
  });

  assert.equal(stats.aspControls, 5);
  assert.equal(stats.linkedStylesheets, 1);
  assert.equal(stats.directives.length, 1);
  assert.ok(!html.includes('<%@ Page'), 'Page 指令不應外露為純文字');

  assert.ok(html.includes('<base href="app://fvs/__ws__/workspace/WebDemo/Pages/" />'));
  assert.ok(html.includes('href="app://fvs/__ws__/workspace/WebDemo/css/main.css"'));
  assert.ok(html.includes("url('app://fvs/__ws__/workspace/WebDemo/img/bg.png')"));

  assert.ok(html.includes('<h1 id="title" data-fvs-line="10"') && html.includes('data-fvs-start='));
  assert.ok(html.includes('data-fvs-line="11"') && html.includes('data-fvs-id="lblOrder"') && html.includes('訂單編號'));
  assert.ok(html.includes('<input type="text"') && html.includes('data-fvs-line="12"') && html.includes('width:200px'));
  assert.ok(html.includes('<select ') && html.includes('data-fvs-line="13"') && html.includes('<option selected>全部</option>'));
  assert.ok(html.includes('<button type="button"') && html.includes('data-fvs-line="17"') && html.includes('btn-primary'));
  assert.ok(html.includes('<table ') && html.includes('data-fvs-line="18"') && html.includes('<th>單號</th>') && html.includes('<th>客戶</th>'));
  assert.ok(html.includes('class="fvs-show-outlines"'));
});

test('transformWebMarkup 支援局部 HTML / ASCX 片段並自動包裝成完整文件', () => {
  const ascx = `<%@ Control Language="VB" %>
<div class="card">
  <asp:TextBox ID="txtMemo" runat="server" TextMode="MultiLine" Rows="4" />
  <uc1:FooterBar ID="footer1" runat="server" />
</div>`;

  const { html } = transformWebMarkup(ascx, {
    filePath: 'C:\\Web\\Controls\\Card.ascx',
    siteRoot: 'C:\\Web',
  });

  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<textarea ') && html.includes('data-fvs-line="3"'));
  assert.ok(html.includes('uc1:FooterBar (footer1)') && html.includes('data-fvs-line="4"'));
});

test('階段 2：inspectElementAt 與 computeElementPatch 精準局部回寫 ASP.NET 控制項並保留 runat/OnClick', () => {
  const src = `<form id="form1" runat="server">
  <asp:Button ID="btnSave" runat="server" Text="儲存" CssClass="btn" OnClick="btnSave_Click" />
</form>`;
  const start = src.indexOf('<asp:Button');
  const end = src.indexOf('/>', start) + 2;

  const info = inspectElementAt(src, start, end);
  assert.equal(info.tagName, 'asp:Button');
  assert.equal(info.isAsp, true);
  assert.equal(info.id, 'btnSave');
  assert.equal(info.text, '儲存');
  assert.equal(info.cssClass, 'btn');
  assert.equal(info.textMode, 'attr');

  const edit = computeElementPatch(src, start, end, {
    id: 'btnConfirm',
    text: '確認送出',
    cssClass: 'btn btn-primary',
    width: '160px',
    visible: 'false',
  });
  assert.ok(edit);
  const next = src.slice(0, edit.rangeStart) + edit.replacement + src.slice(edit.rangeEnd);
  assert.ok(next.includes('ID="btnConfirm"'));
  assert.ok(next.includes('Text="確認送出"'));
  assert.ok(next.includes('CssClass="btn btn-primary"'));
  assert.ok(next.includes('Width="160px"'));
  assert.ok(next.includes('Visible="false"'));
  assert.ok(next.includes('runat="server"'), '不可破壞 runat="server"');
  assert.ok(next.includes('OnClick="btnSave_Click"'), '不可破壞事件處理器');
  assert.ok(next.startsWith('<form id="form1" runat="server">\n  <asp:Button '));

  // 清空屬性時應乾淨移除
  const edit2 = computeElementPatch(next, start, edit.newOpenEnd, { width: '' });
  const next2 = next.slice(0, edit2.rangeStart) + edit2.replacement + next.slice(edit2.rangeEnd);
  assert.ok(!next2.includes('Width='));
});

test('階段 2：精準回寫標準 HTML 的純文字內容、class 與 inline style，且不破壞含子元素的容器', () => {
  const src = `<div class="wrap">
  <h1 id="title" class="hero" style="color: #222">舊標題</h1>
  <div id="box"><span>子節點</span></div>
</div>`;

  // 編輯 <h1>
  const h1Start = src.indexOf('<h1');
  const h1End = src.indexOf('>', h1Start) + 1;
  const h1Info = inspectElementAt(src, h1Start, h1End);
  assert.equal(h1Info.textMode, 'inner');
  assert.equal(h1Info.text, '舊標題');
  assert.equal(h1Info.color, '#222');

  const edit = computeElementPatch(src, h1Start, h1End, {
    text: '新系統標題',
    cssClass: 'hero active',
    width: '320px',
    backgroundColor: '#f5f5f5',
  });
  const next = src.slice(0, edit.rangeStart) + edit.replacement + src.slice(edit.rangeEnd);
  assert.ok(next.includes('<h1 id="title" class="hero active" style="color: #222; width: 320px; background-color: #f5f5f5">新系統標題</h1>'));
  assert.ok(next.includes('<div id="box"><span>子節點</span></div>'), '其他區段完全不受影響');

  // 含子節點的 <div> 應鎖定 textMode 為 none
  const boxStart = src.indexOf('<div id="box">');
  const boxEnd = boxStart + '<div id="box">'.length;
  const boxInfo = inspectElementAt(src, boxStart, boxEnd);
  assert.equal(boxInfo.textMode, 'none');
});
