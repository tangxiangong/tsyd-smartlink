# Desktop 自动更新发布

桌面端使用 Tauri updater 校验签名，GitHub Actions 负责五个平台构建，
腾讯云 COS 默认域名负责向客户端提供 `latest.json` 和更新包。无需自有域名。

## 腾讯云 COS

1. 存储桶使用 `tsyd-1302963684`，地域为广州 `ap-guangzhou`。
2. 建议在存储桶的「域名与传输管理 → 全球加速」中开启全球加速。CI 优先使用
   `tsyd-1302963684.cos.accelerate.myqcloud.com` 就近接入腾讯云网络；如果加速
   端点未启用、拒绝访问或持续出现网络错误，会自动回退广州区域端点。桌面客户端
   始终使用广州默认域名下载。
3. 存储桶可以保持「私有读写」，但必须将 `smartlink/` 文件夹单独设为
   「公有读、私有写」。桌面客户端匿名读取该目录内的更新文件，
   CI 使用密钥写入，并在上传时为每个更新对象显式设置 `public-read`；
   不需要为 Tauri 配置浏览器 CORS。
4. 创建专用 CAM 子用户和 API 密钥，不使用主账号密钥。子用户对该存储桶下的
   `smartlink/*` 对象需要以下权限：

   - `cos:HeadObject`
   - `cos:PutObject`
   - `cos:PutObjectACL`
   - `cos:InitiateMultipartUpload`
   - `cos:ListMultipartUploads`
   - `cos:ListParts`
   - `cos:UploadPart`
   - `cos:CompleteMultipartUpload`
   - `cos:AbortMultipartUpload`

   若要运行手动重置重发工作流，还需要 `cos:DeleteObject` 权限。

CI 会使用以下对象路径：

```text
smartlink/
├── releases/vX.Y.Z/<signed updater artifact>
└── stable/latest.json
```

CI 优先通过全球加速域名上传，并在加速端点不可用时回退广州区域域名。大于
1 MiB 的文件使用分片上传，单个文件同时上传两个分片，并由 COS SDK 缓存
UploadId 以便失败后续传。带版本号的更新包会先上传并检查公开可读，
`stable/latest.json` 最后上传。这样客户端不会读到尚未完整上传的版本。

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

在 GitHub Releases 发布 tag 为 `vX.Y.Z` 的 Release。工作流将：

1. 校验 tag 中的 `X.Y.Z` 与 `package.json`、`Cargo.toml` 和
   `tauri.conf.json` 的版本完全一致，不一致时立即停止发布；
2. 为 Windows x64、macOS x64/arm64、Linux x64/arm64 构建并签名；
3. 把产物和原始 `latest.json` 保留在 GitHub Release；
4. 校验 Windows x64、macOS Intel 和 macOS Apple Silicon 均存在后，将下载地址
   改写为 COS 默认域名，并过滤 Linux 条目；
5. 上传更新包，最后发布 `smartlink/stable/latest.json`。

若五个平台已构建成功、仅 COS 上传因网络中断失败，可手动运行
`desktop-publish-cos` 工作流并填写现有 Release tag。该工作流会复用签名资产，
默认跳过已公开对象并按大小从大到小依次上传 Windows/macOS 更新包，每个文件内部
使用两个分片并发，不会重新构建或删除 GitHub Release 安装包。仅在需要彻底重置
同一版本时启用 `reset_existing`；该选项会先精确删除该版本的 COS 更新对象和
稳定版清单，并要求 `cos:DeleteObject` 权限。

不要用同一个 tag 覆盖已经发布的版本。修复或回滚都应发布一个更高的新版本，
例如从 `v1.2.3` 发布 `v1.2.4`。
