# Desktop 自动更新发布

桌面端使用 Tauri updater 校验签名，GitHub Actions 负责六个平台构建，
腾讯云 COS 默认域名负责向客户端提供 `latest.json` 和更新包。无需自有域名。

## 腾讯云 COS

1. 存储桶使用 `tsyd-1302963684`，地域为广州 `ap-guangzhou`。
2. 在存储桶的「域名与传输管理 → 全球加速」中开启全球加速。CI 上传使用
   `tsyd-1302963684.cos.accelerate.myqcloud.com` 就近接入腾讯云网络，
   桌面客户端仍使用广州默认域名下载。
3. 存储桶可以保持「私有读写」，但必须将 `smartlink/` 文件夹单独设为
   「公有读、私有写」。桌面客户端匿名读取该目录内的更新文件，
   CI 使用密钥写入，并在上传时为每个更新对象显式设置 `public-read`；
   不需要为 Tauri 配置浏览器 CORS。
4. 创建专用 CAM 子用户和 API 密钥，不使用主账号密钥。子用户对该存储桶下的
   `smartlink/*` 对象需要以下权限：

   - `cos:PutObject`
   - `cos:PutObjectACL`

   若要运行手动重置重发工作流，还需要 `cos:DeleteObject` 权限。

CI 会使用以下对象路径：

```text
smartlink/
├── releases/vX.Y.Z/<signed updater artifact>
├── releases/vX.Y.Z/<signed updater artifact>.sig
└── stable/latest.json
```

CI 通过全球加速域名上传，并在网络中断时重试整个更新对象。带版本号的更新包
和独立 `.sig` 会先上传并检查公开可读，`stable/latest.json` 最后上传。清单的
`notes` 按版本倒序汇总截至当前版本的全部 GitHub Release 正文，且清单内仍保留
Tauri updater 验证所需的内嵌签名。客户端根据已安装版本筛选更新范围，所以跨多个
版本升级时不会漏掉中间版本的说明。这样客户端也不会读到尚未完整上传或缺少发布
信息的版本。

## GitHub Actions 配置

在仓库 `Settings → Secrets and variables → Actions` 中配置：

| 类型 | 名称 | 内容 |
| --- | --- | --- |
| Secret | `TAURI_SIGNING_PRIVATE_KEY` | Tauri updater 私钥完整内容 |
| Secret | `COS_SECRET_ID` | 专用 CAM 子用户 SecretId |
| Secret | `COS_SECRET_KEY` | 专用 CAM 子用户 SecretKey |

当前签名私钥没有密码，因此不配置
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私钥只保存在 GitHub Secret 和安全备份中，
不能提交到仓库或上传 COS；仓库只包含公钥。

存储桶名称和地域是非敏感配置，已直接写入 Tauri 配置与 GitHub Actions，
无需再创建 GitHub Variables。

## 发布

发布前，在 `desktop/release-notes/vX.Y.Z/` 中提交 `zh-CN.md` 和 `en.md`。
两份文件只写对应语言的正文，不重复版本标题，不手写语言分区标记。
英文应完整对应中文，包括重要提示和支持平台；可保留 `## 完整变更` /
`## Full Changelog`，客户端会隐藏这些章节。

COS 发布准备阶段以 GitHub 正式 Release 列表决定纳入哪些版本，正文取自版本库。
任何纳入版本缺少语言文件或正文为空都会阻止发布，不使用 GitHub 单语正文代替。
新增版本必须同时补齐两份 Markdown；已有 7 个版本的双语正文随下一次发布一起汇总。
`latest.json.notes` 保持字符串，每个版本下使用 `<!-- locale:zh-CN -->` 或
`<!-- locale:en -->` 开始语言分区，并以 `<!-- /locale -->` 结束。
客户端缓存原始内容，按当前显示语言及已安装版本即时筛选，无需切换语言后重新联网。

在 GitHub Releases 发布 tag 为 `vX.Y.Z` 的 Release。工作流将：

1. 校验 tag 中的 `X.Y.Z` 与 `package.json`、`Cargo.toml` 和
   `tauri.conf.json` 的版本完全一致，不一致时立即停止发布；
2. 为 Windows x64/ARM64、macOS x64/arm64、Linux x64/arm64 构建并签名；
3. 把产物和原始 `latest.json` 保留在 GitHub Release；
4. 读取全部正式 GitHub Release，验证版本库中两种语言的正文，按版本生成双语累计更新说明；
5. v0.5.3 起要求 Windows ARM64 更新条目；旧版本重新发布保持原有目标要求。校验 Windows x64/ARM64、macOS Intel 和 macOS Apple Silicon 均存在后，将下载地址
   改写为 COS 默认域名，并过滤 Linux 条目；
6. 上传更新包，最后发布 `smartlink/stable/latest.json`。

若六个平台已构建成功、仅 COS 上传因网络中断失败，可手动运行
`desktop-publish-cos` 工作流并填写现有 Release tag。该工作流会复用签名资产，
默认跳过已公开对象并按大小从大到小依次上传 Windows/macOS 更新包，不会重新构建
或删除 GitHub Release 安装包。仅在需要彻底重置同一版本时启用 `reset_existing`；
该选项会先精确删除该版本的 COS 更新对象和稳定版清单，并要求
`cos:DeleteObject` 权限。

不要用同一个 tag 覆盖已经发布的版本。修复或回滚都应发布一个更高的新版本，
例如从 `v1.2.3` 发布 `v1.2.4`。
