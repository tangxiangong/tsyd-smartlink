import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

type Target = "macos" | "windows" | "linux";
type Arch = "x64" | "arm64";

const platforms: Record<Target, NodeJS.Platform> = { macos: "darwin", windows: "win32", linux: "linux" };
const architectures = {
  x64: { binary: "x86_64", debian: "amd64" },
  arm64: { binary: "aarch64", debian: "arm64" },
} as const;

interface Package {
  name: string;
  id: string;
  version: string;
  arch: Arch;
  executable: string;
  packageName: string;
  artifactName: string;
  output: string;
  staging: string;
}

function execute(program: string, args: string[], options: { cwd?: string; env?: Record<string, string>; capture?: boolean } = {}): string {
  const result = Bun.spawnSync([program, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: options.capture ? "pipe" : "inherit",
    stderr: "inherit",
  });
  if (!result.success) throw new Error(`${program} 退出状态为 ${result.exitCode}`);
  return result.stdout?.toString() ?? "";
}

function file(path: string): string {
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`缺少打包文件 ${path}`);
  return path;
}

function publish(source: string, output: string) {
  renameSync(file(source), join(output, basename(source)));
}

function packageMacos(app: Package) {
  const bundleName = `${app.name}.app`;
  const bundle = join(app.output, bundleName);
  file(join(bundle, "Contents", "Info.plist"));
  const volume = join(app.staging, "volume");
  mkdirSync(volume);
  const destination = join(app.staging, `${app.artifactName}.dmg`);

  // ditto 保留应用包内的符号链接、资源和签名。
  execute("/usr/bin/ditto", [bundle, join(volume, bundleName)]);
  symlinkSync("/Applications", join(volume, "Applications"));
  execute("/usr/bin/hdiutil", ["create", "-srcfolder", volume, "-volname", app.name, "-format", "UDZO", destination]);
  publish(destination, app.output);
}

function packageWindows(app: Package) {
  const source = join(app.output, app.name);
  const executable = `${app.name}.exe`;
  const target = `${architectures[app.arch].binary}-pc-windows-msvc`;
  const project = join(app.staging, "src-tauri");
  const targetDir = join(app.staging, "target");
  const release = join(targetDir, target, "release");
  const icon = file(resolve("assets/icons/icon.ico"));
  file(join(source, "nsh", "app.json"));
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(release, { recursive: true });
  copyFileSync(file(join(source, executable)), join(release, executable));
  cpSync(join(source, "nsh"), join(project, "nsh"), { recursive: true, verbatimSymlinks: true });

  // Reuse the old NSIS product identity and updater flags with the prebuilt NSH executable.
  // The staging manifest is only read by `tauri bundle`; no Tauri application is built.
  writeFileSync(join(project, "Cargo.toml"), `[package]
name = "tsyd-smartlink-desktop"
version = "${app.version}"
edition = "2024"
authors = ["TSYD"]

[workspace]
`);
  writeFileSync(join(project, "src", "main.rs"), "fn main() {}\n");
  writeFileSync(join(project, "tauri.conf.json"), JSON.stringify({
    productName: app.name, identifier: app.id, version: app.version, mainBinaryName: app.name,
    bundle: {
      active: true, targets: ["nsis"], icon: [icon], resources: { "nsh/": "nsh/" },
      windows: { webviewInstallMode: { type: "skip" }, nsis: { installerIcon: icon } },
    },
  }));

  execute(process.execPath, ["x", "--no-install", "-p", "@tauri-apps/cli", "tauri", "bundle",
    "--target", target, "--bundles", "nsis", "--no-binary-patching", "--ci"], {
    cwd: app.staging, env: { CARGO_TARGET_DIR: targetDir },
  });
  const installers = join(release, "bundle", "nsis");
  const names = readdirSync(installers).filter(name => name.endsWith("-setup.exe"));
  if (names.length !== 1) throw new Error("NSIS 打包应产生一个安装程序");
  renameSync(file(join(installers, names[0])), join(app.output, `${app.artifactName}-setup.exe`));
  // NSH can produce its own installer when Inno Setup is available on the runner.
  rmSync(join(app.output, `${app.name}-setup.exe`), { force: true });
}

function pngSize(path: string): number {
  const image = readFileSync(path);
  if (image.length < 24 || image.toString("hex", 0, 8) !== "89504e470d0a1a0a" || image.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error(`无效的 PNG 图标 ${path}`);
  }
  const width = image.readUInt32BE(16);
  if (!width || width !== image.readUInt32BE(20)) throw new Error(`应用图标须为方形 ${path}`);
  return width;
}

function stageLinux(app: Package, source: string, desktopEntry: string, icon: string) {
  const root = join(app.staging, "root");
  const size = pngSize(icon);
  const paths = {
    app: `/opt/${app.id}`,
    link: `/usr/bin/${app.executable}`,
    legacyLink: "/usr/bin/tsyd-smartlink-desktop",
    desktop: `/usr/share/applications/${app.id}.desktop`,
    icon: `/usr/share/icons/hicolor/${size}x${size}/apps/${app.id}.png`,
    license: `/usr/share/licenses/${app.packageName}/LICENSE`,
  };
  for (const path of Object.values(paths)) mkdirSync(dirname(join(root, path)), { recursive: true });
  cpSync(source, join(root, paths.app), { recursive: true, verbatimSymlinks: true });
  copyFileSync(desktopEntry, join(root, paths.desktop));
  copyFileSync(icon, join(root, paths.icon));
  copyFileSync("LICENSE", join(root, paths.license));

  // NSH 通过实际可执行文件的位置找到旁边的 nsh 资源目录。
  symlinkSync(`${paths.app}/${app.executable}`, join(root, paths.link));
  symlinkSync(paths.link, join(root, paths.legacyLink));
  return { root, paths };
}

function packageLinux(app: Package) {
  const source = join(app.output, app.name);
  const binary = file(join(source, app.executable));
  file(join(source, "nsh", "bundle.nshc"));
  const desktopEntry = file(join(source, `${app.id}.desktop`));
  const icon = file(join(source, `${app.id}.png`));
  const { root, paths } = stageLinux(app, source, desktopEntry, icon);
  const { binary: rpmArch, debian: debArch } = architectures[app.arch];
  const debVersion = app.version.replace("-", "~");
  const cargo = Bun.TOML.parse(readFileSync("Cargo.toml", "utf8")) as { workspace: { package: { authors: string[]; license: string } } };
  const { authors, license } = cargo.workspace.package;
  const summary = `${app.name} desktop client`;
  const debFile = join(app.staging, `${app.artifactName}.deb`);
  const rpmFile = join(app.staging, `${app.artifactName}.rpm`);
  const appImage = join(app.staging, `${app.artifactName}.AppImage`);

  // 发行版打包工具从本机 NSH runner 自动提取共享库依赖。
  const sourceControl = `Source: ${app.packageName}\nMaintainer: ${authors[0]}\nSection: utils\nPriority: optional\n`;
  const binaryControl = `Package: ${app.packageName}\nArchitecture: ${debArch}\nDescription: ${summary}\n`;
  const debian = join(app.staging, "debian");
  mkdirSync(debian);
  writeFileSync(join(debian, "control"), `${sourceControl}\n${binaryControl}`);
  const dependencies = execute("dpkg-shlibdeps", ["-O", "-e", binary], { cwd: app.staging, capture: true });
  const depends = dependencies.match(/^shlibs:Depends=(.+)$/m)?.[1];
  if (!depends) throw new Error("dpkg-shlibdeps 未返回可验证的运行依赖");
  const controlDirectory = join(root, "DEBIAN");
  mkdirSync(controlDirectory);
  writeFileSync(join(controlDirectory, "control"), `${sourceControl.replace(/^Source: .*\n/, "")}${binaryControl}Version: ${debVersion}\nDepends: ${depends}\n`);
  execute("dpkg-deb", ["--root-owner-group", "--build", root, debFile]);
  rmSync(controlDirectory, { recursive: true });

  const rpmTop = join(app.staging, "rpm");
  mkdirSync(rpmTop);
  const spec = join(app.staging, `${app.packageName}.spec`);
  writeFileSync(spec, `%global debug_package %{nil}
Name: ${app.packageName}
Version: ${debVersion}
Release: 1
Summary: ${summary}
License: ${license}

%description
${summary}.

%install
mkdir -p "%{buildroot}"
cp -a -- "$SMARTLINK_INSTALLER_ROOT/." "%{buildroot}/"

%files
${paths.app}
${paths.link}
${paths.legacyLink}
${paths.desktop}
${paths.icon}
%license ${paths.license}
`);
  execute("rpmbuild", ["-bb", "--target", rpmArch, "--define", `_topdir ${rpmTop}`, spec], {
    env: { SMARTLINK_INSTALLER_ROOT: root },
  });
  const rpmOutput = join(rpmTop, "RPMS", rpmArch);
  const rpms = readdirSync(rpmOutput).filter(name => name.endsWith(".rpm"));
  if (rpms.length !== 1) throw new Error("RPM 打包应产生一个应用包");
  renameSync(join(rpmOutput, rpms[0]), rpmFile);

  const appDir = join(app.staging, `${app.packageName}.AppDir`);
  cpSync(source, appDir, { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(appDir, "AppRun"), `#!/bin/sh\napp_dir=$(dirname -- "$(readlink -f -- "$0")")\nexec "$app_dir/${app.executable}" "$@"\n`, { mode: 0o755 });
  const appImageArgs = ["--no-appstream"];
  const runtime = process.env.APPIMAGETOOL_RUNTIME_FILE;
  if (runtime) appImageArgs.push("--runtime-file", file(runtime));
  execute(process.env.APPIMAGETOOL || "appimagetool", [...appImageArgs, appDir, appImage], {
    env: { ARCH: rpmArch, APPIMAGE_EXTRACT_AND_RUN: "1" },
  });
  chmodSync(file(appImage), 0o755);
  for (const installer of [debFile, rpmFile, appImage]) publish(installer, app.output);
}

async function main() {
  const [target, arch, directory] = process.argv.slice(2);
  if (!target || !Object.hasOwn(platforms, target) || !arch || !Object.hasOwn(architectures, arch) || !directory) {
    throw new Error("用法 bun scripts/package-installers.ts <macos|windows|linux> <x64|arm64> <NSH 输出目录>");
  }
  if (process.platform !== platforms[target as Target] || process.arch !== arch) {
    throw new Error(`请在 ${target} ${arch} 的原生 runner 上运行打包`);
  }

  const { name, id, version } = await Bun.file("nsh.json").json();
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]*[A-Za-z0-9]$/.test(name)
    || typeof id !== "string" || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id)
    || typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/.test(version)) {
    throw new Error("nsh.json 的应用名、应用 ID 或版本无效");
  }
  const output = resolve(directory);
  const staging = mkdtempSync(join(output, ".installers-"));
  const artifactName = `${name.replaceAll(" ", "-")}-${version}-${target}-${architectures[arch as Arch].binary}`;
  const app: Package = {
    name, id, version, arch: arch as Arch, output, staging, artifactName,
    executable: name.replace(/[^A-Za-z0-9]/g, ""),
    packageName: "tsyd-smart-link",
  };
  try {
    ({ macos: packageMacos, windows: packageWindows, linux: packageLinux })[target as Target](app);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

await main();
