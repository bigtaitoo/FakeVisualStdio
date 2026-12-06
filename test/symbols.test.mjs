import test from 'node:test';
import assert from 'node:assert';
import { parseSymbols, flattenSymbols, symbolAtLine, SymbolKind as K } from '../src/shared/symbols.mjs';

const brief = (list) => list.map((s) => [s.name, s.kind, s.line, s.endLine, brief(s.children)]);
const names = (list) => flattenSymbols(list).map((s) => `${s.container ? s.container + '.' : ''}${s.name}`);

test('VB.NET：類別、方法、屬性、欄位、Lambda、列舉', () => {
  const src = [
    "' 訂單畫面",
    'Imports System.Data',
    'Namespace Orders',
    '    <Serializable()> _',
    '    Partial Public Class Form1',
    '        Inherits Form',
    '        Private Const MAX_ROWS As Integer = 100',
    '        Friend WithEvents btnCalc As Button',
    '        Public Property Title As String',
    '        Public ReadOnly Property Total As Decimal',
    '            Get',
    '                Return 1',
    '            End Get',
    '        End Property',
    '        Public Sub New()',
    '            InitializeComponent()',
    '        End Sub',
    '        Private Sub btnCalc_Click(sender As Object, e As EventArgs) Handles btnCalc.Click',
    '            Dim f = Function(x As Integer)',
    '                        Return x * 2',
    '                    End Function',
    '            If True Then',
    '                MsgBox("End Sub 不是結束")',
    '            End If',
    '        End Sub',
    '        Function Calc(a As Integer) As Integer',
    '            Return a',
    '        End Function',
    '    End Class',
    '    Public Enum Status',
    '        Open = 1',
    '        Closed',
    '    End Enum',
    '    Public Interface IRepo',
    '        Sub Save()',
    '        Function Load(id As Integer) As Object',
    '    End Interface',
    '    Module Helper',
    '        Declare Function GetTickCount Lib "kernel32" () As Integer',
    '        Sub Main()',
    '        End Sub',
    '    End Module',
    'End Namespace',
  ].join('\r\n');
  const r = parseSymbols(src, 'vb');
  assert.deepStrictEqual(names(r), [
    'Orders', 'Orders.Form1', 'Form1.MAX_ROWS', 'Form1.btnCalc', 'Form1.Title', 'Form1.Total', 'Form1.New',
    'Form1.btnCalc_Click', 'Form1.Calc', 'Orders.Status', 'Status.Open', 'Status.Closed', 'Orders.IRepo',
    'IRepo.Save', 'IRepo.Load', 'Orders.Helper', 'Helper.GetTickCount', 'Helper.Main',
  ]);
  const form = r[0].children[0];
  assert.equal(form.kind, K.Class);
  assert.equal(form.line, 5);
  assert.equal(form.endLine, 29);
  const click = form.children.find((s) => s.name === 'btnCalc_Click');
  assert.equal(click.line, 18);
  assert.equal(click.endLine, 25);
  assert.equal(form.children.find((s) => s.name === 'New').kind, K.Constructor);
  assert.equal(form.children.find((s) => s.name === 'Total').endLine, 14);
  assert.equal(form.children.find((s) => s.name === 'MAX_ROWS').kind, K.Constant);
  assert.equal(symbolAtLine(r, 20).name, 'btnCalc_Click');
});

test('C#：命名空間、類別、建構函式、屬性、方法、欄位、列舉、介面', () => {
  const src = `using System;
namespace OrderSystem.Models
{
    /// <summary>客戶 { 資料 }</summary>
    [Serializable]
    public class Customer : EntityBase, IDisposable
    {
        private readonly string _name = "a { b";
        public const int Max = 10;
        public event EventHandler Changed;
        public string Name { get; set; } = "x";
        public int Age
        {
            get { return _age; }
            set { _age = value; }
        }
        public int Double => Age * 2;
        public Customer(string name) : base(name)
        {
            _name = name;
            if (name == null) { throw new ArgumentNullException(); }
        }
        public async Task<List<int>> LoadAsync(int id, CancellationToken ct = default)
        {
            var list = items.Where(x => { return x > 0; }).ToList();
            return list;
        }
        public int Sum(int a, int b) => a + b;
        public void Dispose() { }
        #region 私有
        private static string Format(string s) { return $"{s} {{"; }
        #endregion
    }
    public enum Level { Low, Mid = 5, High }
    public interface IRepo<T> where T : class
    {
        T Get(int id);
        void Save(T item);
    }
}`;
  const r = parseSymbols(src, 'csharp');
  assert.deepStrictEqual(names(r), [
    'OrderSystem.Models', 'OrderSystem.Models.Customer', 'Customer._name', 'Customer.Max', 'Customer.Changed',
    'Customer.Name', 'Customer.Age', 'Customer.Double', 'Customer.Customer', 'Customer.LoadAsync', 'Customer.Sum',
    'Customer.Dispose', 'Customer.Format', 'OrderSystem.Models.Level', 'Level.Low', 'Level.Mid', 'Level.High',
    'OrderSystem.Models.IRepo', 'IRepo.Get', 'IRepo.Save',
  ]);
  const cust = r[0].children[0];
  assert.equal(cust.line, 6);
  assert.equal(cust.endLine, 33);
  const kinds = Object.fromEntries(cust.children.map((c) => [c.name, c.kind]));
  assert.equal(kinds.Customer, K.Constructor);
  assert.equal(kinds.Name, K.Property);
  assert.equal(kinds.Double, K.Property);
  assert.equal(kinds._name, K.Field);
  assert.equal(kinds.Max, K.Constant);
  assert.equal(kinds.Changed, K.Event);
  assert.equal(cust.children.find((c) => c.name === 'LoadAsync').endLine, 27);
});

test('C#：檔案範圍命名空間', () => {
  const r = parseSymbols('namespace App;\npublic class A\n{\n    void M() { }\n}\n', 'csharp');
  assert.deepStrictEqual(names(r), ['App', 'App.A', 'A.M']);
  assert.equal(r[0].endLine, 6);
});

test('Java：套件、類別、方法、欄位、列舉、匿名類別不列入', () => {
  const src = `package com.abc.tool;

import java.util.*;

/** 工具 */
public class Tool extends Base implements Runnable {
    private static final int MAX = 10;
    private List<String> names = new ArrayList<>();

    public Tool() { super(); }

    @Override
    public void run() {
        Runnable r = new Runnable() {
            public void run() { System.out.println("}"); }
        };
    }

    public static void main(String[] args) throws IOException {
        System.out.println("工具");
    }

    enum Color { RED, GREEN, BLUE; public String lower() { return name(); } }

    interface Listener {
        void onEvent(String e);
    }
}`;
  const r = parseSymbols(src, 'java');
  assert.deepStrictEqual(names(r), [
    'com.abc.tool', 'Tool', 'Tool.MAX', 'Tool.names', 'Tool.Tool', 'Tool.run', 'Tool.main', 'Tool.Color',
    'Color.RED', 'Color.GREEN', 'Color.BLUE', 'Color.lower', 'Tool.Listener', 'Listener.onEvent',
  ]);
  assert.equal(r[1].children.find((s) => s.name === 'MAX').kind, K.Constant);
  assert.equal(r[1].children.find((s) => s.name === 'Tool').kind, K.Constructor);
});

test('PHP：HTML 混寫、命名空間、類別、函式', () => {
  const src = `<html><style> body { color: red; } </style>
<?php
namespace App\\Models;

use Foo\\Bar;

// 使用者 { 類別
class User extends Model
{
    const TABLE = 'users';
    private $name = "{";
    public function __construct($name) { $this->name = $name; }
    public function getName(): string
    {
        return $this->name; # 註解 }
    }
    abstract protected function save();
}

function helper($x) {
    $f = function ($y) use ($x) { return $x + $y; };
    return $f(1);
}
?>
<div><?= helper(1) ?></div>
<script> function notPhp() { } </script>`;
  const r = parseSymbols(src, 'php');
  assert.deepStrictEqual(names(r), [
    'App\\Models', 'App\\Models.User', 'User.TABLE', 'User.$name', 'User.__construct', 'User.getName', 'User.save',
    'App\\Models.helper',
  ]);
  const user = r[0].children[0];
  assert.equal(user.children.find((s) => s.name === '__construct').kind, K.Constructor);
  assert.equal(user.endLine, 18);
});

test('JavaScript / Node.js：函式、類別、箭頭函式、正規表示式', () => {
  const src = `const express = require('express');
const app = express();
const re = /[{}]/g;

function start(port) {
  function inner() {}
  app.listen(port, () => { console.log('}'); });
}

const handler = async (req, res) => {
  res.send(\`產銷 \${req.query.id} {\`);
};

class Repo extends Base {
  cache = new Map();
  constructor(db) { super(); this.db = db; }
  async find(id) { return this.db.get(id); }
  static create() { return new Repo(); }
  get size() { return 0; }
}

module.exports = { start, helper: function () {} };
app.get('/', (req, res) => res.send('ok'));
`;
  const r = parseSymbols(src, 'javascript');
  assert.deepStrictEqual(names(r), [
    'express', 'app', 're', 'start', 'start.inner', 'handler', 'Repo', 'Repo.cache', 'Repo.constructor', 'Repo.find',
    'Repo.create', 'Repo.size',
  ]);
  assert.equal(r.find((s) => s.name === 'handler').kind, K.Function);
  assert.equal(r.find((s) => s.name === 'Repo').endLine, 20);
});
