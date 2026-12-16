// Node.js 22.13+; edits only the bundled template, never the user's projects.
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
const db = new DatabaseSync(fileURLToPath(new URL('../src-tauri/resources/help-project/loreweave.sqlite', import.meta.url)));
const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const h = text => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] });
const link = (text, targetId) => ({ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'manualLink', attrs: { href: null, targetId } }] }] });
const url = (text, href) => ({ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'manualLink', attrs: { href, targetId: null } }] }] });
const textOf = node => (node.text ?? '') + (node.content ?? []).map(textOf).join('');
const cloudId = 'f7e2eb9c-8efe-45ea-bd51-7fba4ea65124';
const mcpId = 'b78c14f2-8a3b-442c-bb01-1e534041a23d';
const settingsId = '0307e83c-3f95-4d7f-8909-dcd5829588d4';
const faqId = '848fd3aa-b192-4848-9b71-c77e3c415d29';
function save(id, content) {
  const serialized = JSON.stringify({ type: 'doc', content });
  db.prepare('UPDATE documents SET content=?, updated_at=? WHERE id=? AND content<>?').run(serialized, '2026-12-16 00:00:00', id, serialized);
  db.prepare('DELETE FROM document_references WHERE source_document_id=?').run(id);
  const targets = new Set();
  function walk(node) {
    for (const mark of node.marks ?? []) if (mark.attrs?.targetId) targets.add(mark.attrs.targetId);
    if (node.type === 'flagToken' && node.attrs?.targetId) targets.add(node.attrs.targetId);
    for (const child of node.content ?? []) walk(child);
  }
  content.forEach(walk);
  for (const target of targets) db.prepare('INSERT INTO document_references VALUES (?,?)').run(id, target);
}
function chapter(id, title, order, content) {
  db.prepare("INSERT OR IGNORE INTO documents(id,title,kind,sort_order) VALUES (?,?,'body',?)").run(id, title, order);
  save(id, content);
}
db.exec('BEGIN IMMEDIATE');
try {
  chapter(cloudId, '05｜配置个人云同步', 4, [
    h('开始前'),
    p('云同步默认关闭。你需要自己的 Linux x86_64 VPS、独立子域名，以及 Nginx、Certbot、systemd 等依赖。请将域名正确解析到服务器，确保 80/443 端口可访问。没有服务器也可以正常使用本地编辑、备份和导入导出。'),
    h('一、部署服务器'),
    p('在服务器终端依次运行以下命令，再选择安装。脚本从 GitHub 正式 Release 下载预编译包，无需在 VPS 编译 Rust。'),
    p('curl -fSL https://raw.githubusercontent.com/husterhyx/Loreweave/main/deploy/server/manage.sh -o /tmp/loreweave-manage.sh'),
    p('sudo bash /tmp/loreweave-manage.sh'),
    p('按照提示输入域名、证书邮箱和本机监听端口（默认 32110），确认后安装。请使用未被其他 Nginx 站点占用的子域名。保存本次显示的连接 Token，遗失后只能轮换，不能重新查看原值。'),
    url('完整部署要求与维护说明', 'https://github.com/husterhyx/Loreweave/blob/main/docs/server-management.md'),
    h('二、连接桌面端'),
    p('打开「应用设置 → 本地存储 → 云端同步」。服务器地址填写自己的 HTTPS 地址，例如 https://sync.example.com，不追加 /api/v1 或本机监听端口；再填写连接 Token。'),
    p('点击「测试连接」。连接成功后，打开「启用自动同步全部项目」，点击「保存配置」，再点击「立即同步」。确认待同步项清空且上次成功时间更新。'),
    p('在其他设备填写同一地址和 Token。启用后同步全部项目（包括示例和帮助项目）及图片；同名但不同 UUID 的项目会同时保留。主题、字体和阅读位置各设备独立。'),
    p('项目类型、创作说明、记忆和摘要仅保存在本机。换机前请导出完整项目备份，导入后将得到独立副本。'),
    h('三、日常使用与恢复'),
    p('应用运行时，本地保存后约 3 秒触发同步，每 30 秒检查云端变化。离线可继续编辑，联网后自动重试；也可点击「立即同步」。'),
    p('同一文档按版本顺序采用较新修改，覆盖和删除记录保留 30 天。在「恢复记录」选择内容，检查预览后点击「恢复此版本」。同步不是独立备份，重要修改前仍建议创建本地安全备份。'),
    p('关闭自动同步后须点击「保存配置」，不会删除云端数据。Token 存储于 Windows 凭据管理器，已保存时可留空；服务器管理员可以读取正文，当前不是端到端加密。'),
    h('四、排查问题'),
    p('连接失败时检查地址、DNS、HTTPS 证书和 Token。服务器上可执行 sudo loreweave-manage diagnose。Token 遗失时执行 sudo loreweave-manage rotate-token，再更新各设备。'),
    p('恢复服务器备份后，客户端会暂停上传并提示重新对账。「重新合并本地」保留本地修改参与合并；「以云端重建本地」会隐藏云端不存在的本地项目。先确认备份与目标，再选择处理方式。'),
  ]);
  chapter(mcpId, '06｜通过 MCP 连接 AI', 5, [
    h('MCP 能做什么'),
    p('Loreweave 内置本机 MCP 服务，让 Codex 等 AI 客户端读取、搜索和编辑获授权的项目，也能管理目录、引用和 Flag。MCP 默认关闭，仅在 Loreweave 运行时提供服务。'),
    h('一、启用与授权'),
    p('打开「应用设置 → AI 功能」，启用 MCP，检查服务运行状态。按项目选择权限。只读适合检索和检查，读写建议仅允许提交审阅意见、回复、检查记录、待确认记忆与候选事件，完整读写允许直接保存修改。'),
    h('二、复制客户端配置'),
    p('在设置页直接复制 Codex TOML 或通用 JSON 配置，其中包含当前服务地址和 Token。将配置加入对应客户端的 MCP 配置文件，重新加载连接。JSON 适用于支持 Streamable HTTP 和自定义请求头的客户端，不同客户端的入口可能不同。'),
    p('连接配置包含访问凭据，不要公开或提交到仓库。重置 Token 后，旧配置将失效，需要重新复制配置并连接。云同步 Token 与 MCP Token 是不同用途的凭据。'),
    h('三、编辑保护与等待'),
    p('AI 应先读取最新项目和文档版本，再提交修改。碰上自动保存、本地写入或云同步时，MCP 最多等待 4 秒，完成后继续。持续输入、保存失败或版本冲突时仍会停止写入，不会强制覆盖本地草稿。'),
    p('提示待保存时，请暂停输入并检查保存状态；提示本地写入或云同步忙碌时，等待完成。遇到版本冲突应重新读取并核对内容，不要盲目重复提交。'),
    h('四、恢复 AI 修改'),
    p('MCP 写操作保留本地恢复记录，可在 AI 设置页查看。原位恢复需要通过冲突检查；已有后续修改时优先恢复为项目副本，再比较内容。MCP 恢复记录与云同步恢复记录分别管理。'),
    h('五、让 AI 少读重复内容'),
    p('查资料时可以让 AI 先获取精简目录或搜索结果，再按需读取大纲、文字或带引用和 Flag 的正文。一次最多可批量读取 10 篇。需要修改时，请让 AI 先取对应位置的完整富文本块。'),
    p('AI 可用 get_project 的 includeSettingTypes 参数查看项目中的自定义设定类型。搜索和写作上下文支持按类型名查找。例如搜「引航员」能找到沈砚，搜「黄铜哨」会直接显示「随身物：缺角的黄铜哨」。'),
    p('开始写作前，可以请 AI 用 get_changes 建立基线并保留游标。下次带这个游标查询，就能看到期间新增、修改、移动、排序或删除的项目内容。所有分页处理成功后再换用新游标。'),
    p('只比较已保存的内容。游标由客户端保留，只适用于这台电脑上的原项目。关闭服务、撤销授权、删除项目或游标过期后，需要重新建立基线。写作和自动保存不会触发模型调用。'),
    h('六、项目记忆和摘要'),
    p('创建项目时选择类型，也可以从项目管理菜单进入「项目设置」更改类型和创作说明。切换类型保留已有文档。'),
    p('在侧栏打开「项目记忆」，或选中文字后点浮动工具栏的「记」。用「本文记忆与摘要」为当前文档写摘要、记事件、查看来源。原文有变时，请先复核再更新。'),
    p('外部 AI 可以通过 get_context 读取相关的已确认资料。只读连接也能查看候选和历史。读写建议提交的资料一律待确认。完整读写连接可以提交候选，作者在「待确认」中审核。项目设置可分别开启摘要、事件和待解决问题的自动接受。'),
    p('在「批量摘要」中选择最多 10 篇，复制请求给已连接 MCP 的 AI。普通写作和保存不调用模型。项目记忆随本地项目备份保存，暂不参与云同步。'),
    h('七、批注与审阅'),
    p('选中文字点「评」或打开侧栏「审阅中心」。可以写批注、待办、修改提醒，回复讨论或把决定转为记忆草稿。审阅资料随完整备份保存，暂不参与云同步。'),
    p('「本地检查」可开关保存后的轻提示和编辑器标记。查看失效引用、Flag 铺垫或回收状态、待复核记忆，均无需 AI。'),
    p('在「请求 AI 审阅」中选范围和检查方向，复制请求并发给已连接的客户端。选区、当前文档、增量或全项目审阅均由作者发起。增量范围包括未检查的内容。'),
    p('点击批注定位原文和证据，查看整篇对比，逐条编辑后接受、拒绝或撤销。遇到重复文字、复杂格式或版本变化请手动核对。标记刻意安排后可在下一次讨论中追溯。'),
    h('八、事件与时间线'),
    p('打开侧栏「时间线」，点「新建事件」。只填名称就能保存。选中正文点「事」可新建事件，或选择已有事件，追加主要来源、回忆、提及或补充说明。来源待复核时请核对摘录。'),
    p('「故事顺序」按故事中的时间排列，「叙述顺序」按原文位置排列。同一事件在不同章节出现多次时，选叙述顺序即可逐处回看。「事件层级」可展开子事件，「参与者对照」每列一个事件，勾表示该行人物或群体参与了这件事。点勾或标题可查看详情。'),
    p('浏览时点右上角 × 或按 Esc，可暂时收起时间线。点事件的相关资料或原文来源可直接跳转到文档。再点侧栏「时间线」就能接着查看刚才的事件，筛选和滚动位置都会保留。文档有改动时点「刷新」核对来源。切换项目或退出应用后会结束本次查看。'),
    p('点顶部「新建时间线」，可选择公历、相对天数、自定义纪年、纯事件顺序或自由描述。创建后自动切换到新时间线。相对天数填整数。不同时间线之间可关联事件，程序不会推算时差。'),
    p('在「管理」中点击时间线名称可查看事件，点「编辑」可改名或调整时间表达。编辑时仍可从顶部新建时间线，未保存的修改会保留。写事件时也可以在「所属时间线」旁新建时间线，点「创建并选用」即可继续写事件。'),
    p('用 MCP 查事件时，参与者可以选人物或群体，地点需要选地点设定。指定的 ID 不存在或类型不匹配时，工具会提示应修正哪个参数。有效的筛选没有对应事件时才会返回空列表。'),
    p('同一个世界的主线和支线可以共享时间线。为事件添加标签，筛选后点「保存视图」。删除视图会保留事件。在项目记忆中可将已确认的关键事件转为或关联到时间线事件。'),
    p('在「管理」中复制事件提取请求，发给外部 AI。「待确认」按时间顺序列出候选，详情底部始终可确认或拒绝。允许直接写入正式事件需要完整读写权限并在这里单独开启。日常操作不调用 AI，时间线随完整备份保存，暂不参与云同步。'),
    url('完整 MCP 工具与配置说明', 'https://github.com/husterhyx/Loreweave/blob/main/docs/mcp.md'),
  ]);
  const guideId = 'df08a208-0d28-4e7c-84d0-13a9433be604';
  const guide = JSON.parse(db.prepare('SELECT content FROM documents WHERE id=?').get(guideId).content).content;
  const from = guide.findIndex(n => textOf(n) === '四、添加第一份设定');
  const to = guide.findIndex(n => textOf(n) === '五、补充说明与手动链接');
  if (from < 0 || to <= from) throw new Error('Missing setting guide');
  guide.splice(from + 1, to - from - 1,
    p('新建文档时先选文档类别，再填名称。在目录中新建会自动锁定类别。同一个新建窗口内切换类别，已填的名称、设定资料和封面选择都会保留。关闭窗口会丢弃这份草稿。'),
    p('展开侧栏「设定」，点「新建设定」。名称就是文档标题，项目内的设定名称不能重复。选择主类型并写一句简短介绍。已有设定可点标题下的「编辑资料」补充，旧文档可继续正常写作。'),
    p('「目录」按文件夹整理，「类型」按设定类型浏览同一批文档。自定义类型可继承一个基础类型的功能，例如「神明」继承人物。职业、故乡等资料可作为自定义属性添加。'),
    p('自定义类型默认用紫色。新建或编辑设定时，可在「类型颜色」中改色。保存后，当前项目中该类型的「编辑资料」按钮、悬浮卡片标签和左侧分组箭头会一起变色。'),
    p('每篇设定可选一张封面，支持上传本地图片。设定正文中已有图片时，在「编辑资料」中点「从正文选取」。选中在线图片后，保存时会下载一份本地副本。移除封面不会删除正文里的图片。'),
    p('在正文关联词、左侧设定列表或右侧「本文关联」上悬停，查看设定的封面、名称、类型、别名和简介。未填写资料的旧设定仍预览正文开头的内容。'),
    p('在自定义属性旁勾选「悬浮显示」，可让最多 4 项属性出现在资料卡上。默认不显示。未勾选的属性仍可在完整资料、搜索和授权的 MCP 读取中查看。悬停不会触发 AI 调用。'),
    p('输入设定名称后换段或移开编辑焦点，编辑器会自动关联。别名默认仅供搜索，可以为「小禾」这样的专属别名打开自动关联。修改别名不会替换原文或改变已有引用。'),
    p('「父亲」可能指不同的人。选中这处文字，点浮动工具栏的「设」，查找具体人物并点「完成」。再次选中可换目标或「解除此次关联」，以后也可恢复自动关联。'),
    p('新建事件时填写人物或群体的称谓和地点，可在旁边选择对应设定，也可先保留文字。打开设定后，点右侧「相关事件与人物经历」反查。参与者对照支持按人物或群体筛选。'),
    p('新增的设定资料和时间线保存在本机。换设备前请导出完整项目备份。'));
  save(guideId, guide);
  const settings = JSON.parse(db.prepare('SELECT content FROM documents WHERE id=?').get(settingsId).content).content;
  settings[0] = p('应用设置用于调整显示、写作、本地备份、云同步和 AI 接入。界面偏好自动保存在本机；云同步需要点击「保存配置」，MCP 以设置页显示的运行状态与授权为准。');
  const pos = settings.findIndex(n => textOf(n) === '关于与更新');
  if (pos >= 0 && textOf(settings[pos + 1]).includes('自动检查更新')) {
    settings[pos + 1] = p('开启「自动检查更新」后，安装版启动时最多每 24 小时检查一次。只有 GitHub 正式版高于当前版本时才会提示更新。开发模式下可手动检查。检查更新不会上传项目内容。');
  }
  // Replace the addendum on subsequent runs instead of duplicating it.
  const existing = settings.findIndex(n => textOf(n) === '云同步与 AI 接入');
  if (existing >= 0) settings.splice(existing, pos - existing);
  const insertAt = settings.findIndex(n => textOf(n) === '关于与更新');
  settings.splice(insertAt, 0, h('云同步与 AI 接入'), p('「本地存储」按项目目录、本地安全备份、项目导入导出和云端同步分区。只有主动启用同步才会上传全部项目与图片。「AI 功能」用于管理本机 MCP 服务、项目权限、客户端配置及恢复记录。'), link('05｜配置个人云同步', cloudId), link('06｜通过 MCP 连接 AI', mcpId));
  save(settingsId, settings);
  const faq = JSON.parse(db.prepare('SELECT content FROM documents WHERE id=?').get(faqId).content).content;
  const deletion = faq.findIndex(n => textOf(n).startsWith('删除操作无法撤销。'));
  if (deletion >= 0) faq[deletion] = p('普通删除没有即时撤销按钮。重要操作前请导出或创建本地备份；启用云同步后，可从最近 30 天的覆盖/删除记录恢复。MCP 修改另有本地恢复记录，恢复范围以实际记录为准。');
  const oldDelete = faq.findIndex(n => textOf(n).includes('其中的文档也会被永久删除'));
  if (oldDelete >= 0) faq[oldDelete] = p('删除文档前请先检查关联。删除 Flag 会移除正文中的对应标记；删除目录会同时删除其中的文档。');
  if (!faq.some(n => textOf(n) === '如何使用云同步或连接 AI？')) faq.push(h('如何使用云同步或连接 AI？'), link('云同步：部署、连接与多设备恢复', cloudId), link('MCP：客户端配置、自动保存等待与冲突处理', mcpId));
  save(faqId, faq);
  if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Invalid bundled database');
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Broken foreign keys');
  db.exec('COMMIT');
  console.log('Updated bundled help; SQLite integrity and foreign keys verified.');
} catch (error) { db.exec('ROLLBACK'); throw error; }
finally { db.close(); }
