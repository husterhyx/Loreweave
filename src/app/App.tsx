import { useMemo, useState } from "react";

type Kind = "设定" | "正文" | "补充说明" | "Flag";
const documents = [
  { id: "world", title: "阿斯特拉大陆", kind: "设定" as Kind, words: 1280 },
  { id: "hero", title: "林霁", kind: "设定" as Kind, words: 864 },
  { id: "chapter-one", title: "第一章 · 雨夜来信", kind: "正文" as Kind, words: 1826 },
  { id: "chapter-two", title: "第二章 · 雾港", kind: "正文" as Kind, words: 2160 },
  { id: "notes", title: "时间线待确认事项", kind: "补充说明" as Kind, words: 246 },
  { id: "flag", title: "银钥匙的去向", kind: "Flag" as Kind, words: 92 },
];
const kinds: Kind[] = ["设定", "正文", "补充说明", "Flag"];

export default function App() {
  const [activeId, setActiveId] = useState("chapter-one");
  const [preview, setPreview] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [query, setQuery] = useState("");
  const active = documents.find((document) => document.id === activeId) ?? documents[0];
  const visible = useMemo(() => documents.filter((document) => document.title.includes(query) && (!preview || (document.kind !== "补充说明" && document.kind !== "Flag"))), [preview, query]);

  return <main className={`workbench ${inspectorOpen ? "" : "inspector-collapsed"}`}>
    <button className="inspector-toggle" onClick={() => setInspectorOpen((open) => !open)}>{inspectorOpen ? "收起信息栏" : "显示信息栏"}</button>
    <aside className="sidebar">
      <header className="brand"><i>L</i><div><b>Loreweave</b><small>故事工作台</small></div><button>•••</button></header>
      <button className="project">●　星海纪事 <span>⌄</span></button>
      <div className="create"><button>＋　新建文档</button></div>
      <label className="search">⌕　<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索文档" /></label>
      <nav>{kinds.filter((kind) => !preview || (kind !== "补充说明" && kind !== "Flag")).map((kind) => <section key={kind}><h3>⌄　{kind}<small>{visible.filter((document) => document.kind === kind).length}</small></h3>{visible.filter((document) => document.kind === kind).map((document) => <button key={document.id} className={active.id === document.id ? "active" : ""} onClick={() => setActiveId(document.id)}>{kind === "Flag" ? "⚑" : "▤"}　{document.title}</button>)}</section>)}</nav>
      <footer><button onClick={() => setSettingsOpen(true)}>⚙　设置</button><small>● 已保存</small></footer>
    </aside>
    <section className="editor"><header className="topbar"><p>星海纪事　/　{active.kind}</p><div><small>● 所有更改已保存</small><span><button className={!preview ? "selected" : ""} onClick={() => setPreview(false)}>✎ 编辑</button><button className={preview ? "selected" : ""} onClick={() => setPreview(true)}>◉ 预览</button></span></div></header><div className="page-wrap"><article><div className="tag">{active.kind}</div><h1>{active.title}</h1><p className="meta">◷ 更新于 刚刚　·　{active.words.toLocaleString("zh-CN")} 字</p>{!preview && <div className="toolbar"><b>B</b>　<em>I</em>　<s>S</s>　│　H1　H2　●　•••</div>}<div className="prose" contentEditable={!preview} suppressContentEditableWarning><p>雨从黄昏一直下到夜里。林霁推开旅店的窗，雾港的灯火在湿漉漉的石板路上铺成一道模糊的金线。</p><p>信封压在桌角，没有署名，只在蜡封上留着一枚银色的钥匙印记。她知道，那是父亲失踪前最后留下的标记。</p><blockquote><b>设定关联</b>银钥匙属于旧王室的密库，每一把都对应一段被遗忘的航路。</blockquote><p>门外响起第三次敲门声时，壁炉里的火焰忽然矮了一截。</p>{!preview && <p className="placeholder">继续书写……</p>}</div></article></div></section>
    <aside className="inspector"><header><div><b>文档信息</b><small>概览与关联</small></div><button>×</button></header><div className="summary"><p>文档类型 <b>{active.kind}</b></p><p>字数 <b>{active.words.toLocaleString("zh-CN")}</b></p><p>最后修改 <b>刚刚</b></p></div><section><h2>⌁　反向链接　<small>2</small></h2><Card title="阿斯特拉大陆" text="提及了“雾港”与“银钥匙”" /><Card title="林霁" text="提及了本章节事件" /></section><section><h2>⚑　相关 Flag　<small>1</small></h2><div className="flag">●　<div><b>银钥匙的去向</b><small>已埋设，等待回收</small></div></div></section><div className="hint"><b>写作提示</b><p>这是示例数据。接入本地项目后，这里会显示真实的关联与状态。</p></div></aside>
    {settingsOpen && <div className="overlay" onMouseDown={() => setSettingsOpen(false)}><section className="settings" onMouseDown={(event) => event.stopPropagation()}><header><div><b>设置</b><small>偏好会在后续保存到本地项目</small></div><button onClick={() => setSettingsOpen(false)}>×</button></header><Setting title="深色主题" detail="跟随 Loreweave 的默认阅读界面" /><Setting title="自动保存" detail="编辑时自动保存草稿" /><div className="setting"><div><b>正文字号</b><small>当前为舒适阅读大小</small></div><button>16 px　⌄</button></div></section></div>}
  </main>;
}

function Card({ title, text }: { title: string; text: string }) { return <button className="card">▤　<span><b>{title}</b><small>{text}</small></span>›</button>; }
function Setting({ title, detail }: { title: string; detail: string }) { return <div className="setting"><div><b>{title}</b><small>{detail}</small></div><button className="toggle">●</button></div>; }
