# 使用 MCP 连接 AI

Loreweave 1.2.0 内置本机 MCP Server。外部 AI 可以浏览、搜索和管理你授权的创作项目；Loreweave 必须保持打开。无需安装 Node.js 或额外的 MCP 服务程序。

## 连接步骤

1. 打开「应用设置 → AI 功能」。
2. 启用 MCP，确认显示「正在运行」。默认地址为 `http://127.0.0.1:39271/mcp`。
3. 将需要使用的项目设为「只读」或「读写」。新项目默认不允许访问；创建项目需要单独开启权限。
4. 点击「复制 Codex 配置」或「复制 MCP JSON 配置」，粘贴到客户端并重新连接。

复制内容会自动包含当前端口及真实 Token，不需要替换占位符。修改端口或重置 Token 后，应重新复制配置。剪贴板不可用时，可以选中配置文本框手动复制。

### Codex

将复制内容合并到自己的 `~/.codex/config.toml`，不要覆盖其他配置，也不要重复添加同名表。结构如下（此处 Token 为示例）：

```toml
[mcp_servers.loreweave]
url = "http://127.0.0.1:39271/mcp"
http_headers = { Authorization = "Bearer 示例Token" }
tool_timeout_sec = 120
```

配置字段依据 [Codex MCP 文档](https://developers.openai.com/codex/mcp/)。Loreweave 不会修改你的 Codex 配置文件。

### 支持 HTTP MCP 的其他客户端

「复制 MCP JSON 配置」生成以下结构，实际复制时带有真实 Token：

```json
{
  "mcpServers": {
    "loreweave": {
      "type": "http",
      "url": "http://127.0.0.1:39271/mcp",
      "headers": { "Authorization": "Bearer 示例Token" }
    }
  }
}
```

这是一种常见客户端配置结构，不是 MCP 协议规定的统一配置文件格式。目标客户端须支持 **Streamable HTTP** 和自定义请求头；某些客户端使用 `servers` 根字段或图形化配置，需要按其界面填写 URL 与 Authorization。仅支持 stdio 的客户端不能直接使用此配置。云端运行的 AI 服务也不能直接访问你电脑的 `127.0.0.1`。

配置包含访问凭据，请不要提交到公开仓库或分享给别人。Token 存在 Windows 凭据管理器中，不参与项目云同步。重置后旧 Token 立即失效。

## 工具与写入约定

- 项目：`list_projects`、`get_project`、`create_project`、`rename_project`、`delete_project`。
- 目录：`list_directories`、`create_directory`、`rename_directory`、`delete_directory`、`reorder_directories`。
- 文档：`list_documents`、`read_document`、`create_document`、`update_document`、`edit_document`、`move_document`、`delete_document`、`reorder_documents`。
- 检索：`search_documents`、`get_references`。
- 引用及 Flag：`insert_reference`、`remove_reference`、`insert_flag`、`update_flag`、`remove_flag`。
- 恢复：`list_recovery`、`restore_operation`。

列表默认每页 50 项，最多 200 项，使用 `offset` / `limit` 和返回的 `nextOffset` 翻页。读取正文返回 `items`（TipTap 顶层块）、`text` 和 `revision`；后续页携带同一 `expectedRevision`。普通列表不包含完整正文。

写操作使用唯一 UUID `operationId`。重试同一次请求时必须保留同一 ID 和参数。`get_project` 的版本用于项目、目录、创建文档和排序；文档读取返回的版本用于已有文档编辑、移动、删除及标记修改。

局部编辑示例：

```json
{
  "projectId": "项目ID",
  "documentId": "文档ID",
  "expectedRevision": "读取时返回的版本",
  "operationId": "新生成的UUID",
  "edits": [
    {
      "index": 1,
      "deleteCount": 0,
      "blocks": [{ "type": "paragraph", "content": [{ "type": "text", "text": "插入的新段落" }] }]
    }
  ]
}
```

同一请求中的 edits 顺序执行，后一个索引针对前一个操作完成后的内容。未被替换的块保留格式、图片和特殊节点。图片只能引用该项目已有的 `assetId`；接口不提供任意本机文件读取或远程下载。

创建 Flag 使用 `create_document` 并指定 `kind: "flag"`。`insert_flag` 在指定块末尾插入铺垫（`setup`）或回收（`payoff`）；`get_references` 返回 tokenId，供后续修改或移除。删除文档清理引用索引，但不静默改写其他文档正文。

## 冲突与恢复

有本地待保存内容、正在保存或同步时，MCP 写入会被拒绝。版本变化也会拒绝写入，AI 应重新读取再决定如何修改。检查与提交之间恰好发生的输入通过保存版本校验保护，不会自动覆盖；应用提供草稿复制、保存副本和读取最新版本入口。冲突草稿额外保存在本机浏览器存储的 `loreweave-conflict-draft` 项中。

恢复记录独立于云同步。当前实现按操作保存项目结构及文档快照；删除项目还额外创建含素材的完整备份。素材沿用现有保守保留机制。记录存在安装版 `%APPDATA%\Loreweave\mcp`，开发版存在仓库根目录 `mcp`，两者隔离。

「AI 功能 → 操作与恢复记录」可原位恢复或恢复为新项目。原位恢复会检查项目在该操作之后是否发生变化；有后续修改时必须恢复副本。恢复也记录为新操作，并进入现有云同步流程。已删除项目原位恢复后，不自动重新授予 MCP 权限。

已完成记录保留 30 天，启动时清理过期记录，也可手动执行同一清理。中断记录不会自动清理；`prepared` 表示未确认完成，`committed` 表示数据库事务已提交但最终响应未登记完毕。这些状态不能盲目以新 operationId 重做，应查看记录及当前项目；恢复副本可保留旧内容。幂等记录过期后，不应重试旧 operationId。

## 常见问题

- 连接被拒绝：确认应用仍打开，MCP 已启用，端口与配置相同。端口占用时更换端口并重新复制配置。
- `401`：Token 缺失或已失效；重新复制配置。
- `403`：Host 或 Origin 不符合本机服务限制；浏览器网页不能作为任意来源直接调用。
- `PERMISSION_DENIED`：项目没有相应授权，或服务已关闭。
- 写操作遇到待自动保存、本地写入或云同步时，会最多等待 4 秒，期间完成则继续；不会强制保存或丢弃本地草稿。
- `EDITING_CONFLICT`：等待后仍有待保存草稿，或存在保存冲突。暂停输入并检查应用中的保存状态，处理冲突后重新读取版本再尝试。
- `BUSY`：提示会区分本地写入、云同步尚未完成或编辑器未就绪；等待对应操作结束后重试。
- `VERSION_CONFLICT`：重新读取；应用中的本地草稿不会被自动覆盖。
- `RECOVERY_CONFLICT`：恢复为副本，避免覆盖后续修改。

协议由 [官方 Rust SDK](https://github.com/modelcontextprotocol/rust-sdk) 实现；服务只监听回环地址，不提供公网访问。
