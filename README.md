# LuvPet Windows

![LuvPet · Windows 与 Android 的 Live2D 桌宠](docs/media/cover.png)

Live2D 桌宠和动态壁纸。导入 ViewerEX 角色包或模型 JSON，即可预览模型并使用其兼容的互动内容。

**[Windows 安装包](https://github.com/jiangyunxi222/LuvPet-Windows/releases/latest)** · [Android APK](https://github.com/jiangyunxi222/LuvPet-Android/releases/latest)

[Windows 与安卓功能对照清单](docs/FEATURE_COMPARISON.md) · [LuvPet 角色包协议](https://github.com/jiangyunxi222/LuvPetTool/blob/main/PROTOCOL.md)

## 角色库

- **Garupa** 收录 Poppin’Party、Roselia、Pastel＊Palettes 等《少女乐团派对！》角色。[工坊 WPK](https://github.com/jiangyunxi222/GarupaLive2D-Workshop/releases/latest)
- **OurNotes** 收录夢限大みゅーたいぷ、millsage、一家Dumb Rock! 等《BanG Dream! Our Notes》角色。[工坊 WPK](https://github.com/jiangyunxi222/OurNotesLive2D-Workshop/releases/latest)

MyGO!!!!! 与 Ave Mujica 在两库均有收录，模型和衣装随游戏版本而异。

## 角色实录

![Windows 实录。长崎爽世播放动作并切换衣装](docs/media/windows-demo.gif)

*MyGO!!!!! · 长崎爽世（Garupa）· Windows 动作与换装实录*

## 安装与使用

### Windows

1. 运行发布页的 Windows 安装包。安装向导可选目录和桌面快捷方式。
2. 点「更换模型」，导入模型或选择已有模型记录。点「桌宠」或「壁纸」开启对应的桌面显示。
3. 左键拖动桌宠，**Shift + 滑轮**缩放。完整角色包点腿部开菜单。右击托盘 **b\*** 可调大小、层级，或退出桌宠和壁纸。
4. 打开 WPK 或 LPK 后，在「设置 → 导出角色包」可保留原包配置或导出通用底包。制作新包使用独立的 LuvPetTool。[LuvPetTool](https://github.com/jiangyunxi222/LuvPetTool)
5. 在导入页或模型记录打开「创意工坊」。可按角色或乐队搜索、按 GitHub 角色库筛选。下载完成后在模型记录中使用。

LuvPet 1.0.0 沿用 Windows 独立版的安装目录和用户数据。此前 Windows 1.0.1 的安装和模型记录留在旧版目录，需要在 LuvPet 中重新选择要使用的模型。

关闭主窗口后，托盘继续运行已开启的桌宠和壁纸。「退出壁纸」会露出原系统壁纸。「退出程序」关闭托盘和桌面显示。可在 Windows「设置 → 应用 → 已安装的应用」卸载。

### Android

1. 在 Android 11 及以上安装安卓版，导入 WPK、LPK 或带配套素材的模型 JSON。[LuvPet Android 发布页](https://github.com/jiangyunxi222/LuvPet-Android/releases/latest)
2. 点「显示桌宠」并授予浮窗权限。单指拖动，双指缩放。
3. 完整角色包点腿部开菜单。创意工坊 WPK 和 ViewerEX LPK 保留可识别的包内触控，可在设置中开启三点菜单。可从应用或桌宠通知退出。

## 导入格式

| 文件 | Windows | Android |
| --- | --- | --- |
| Live2D 模型 JSON | 选择 `*.model.json` / `*.model3.json`，保留配套素材的相对路径 | 选择模型 JSON 后授权素材目录 |
| LPK / WPK | 预览、桌宠与壁纸，支持包内动作等触控 | 预览、桌宠与壁纸，支持包内动作等触控 |

角色包可从两个工坊发布页下载。WPK、LPK 可携带可选的 `LovePetConfig/`。Windows 加载工坊 WPK 中校验通过的作者扩展，包括触控、图层和素材替换。导出「带 LuvPet 配置」可保留源包里的安卓用户配置，供安卓恢复。「通用底包」只导出 ViewerEX 所需的模型和素材。[角色包协议](https://github.com/jiangyunxi222/LuvPetTool/blob/main/PROTOCOL.md) · [Android 导入说明](https://github.com/jiangyunxi222/LuvPet-Android#luvpet-android)

创意工坊 LPK 如需配套的 `config.json`，可导入包含它的完整 WPK。Windows 安装包内置 Cubism 2 和 Cubism 3+ 网页运行库。

## 壁纸和演出

- 在「设置 → 壁纸设置」添加图片、循环视频和特效。可调整图层顺序、透明度、大小和位置，也可以保存场景并重新使用。
- 在 Windows 的纯享、桌宠和壁纸编辑器中，按住 Alt 滚动可旋转，按住 Alt 双击可复位。触屏支持三指旋转和三指双击复位。壁纸图层也可用旋转滑杆调整。
- 点击「纯享」全屏预览。Windows 将鼠标移到窗口顶部可唤出控件，按 `Esc` 退出。在「壁纸设置 → 显示器」选择屏幕，再应用当前角色和图层。每块屏幕可独立应用或退出。
- 按住壁纸的空白区域约 0.3 秒再移动，角色视线随拖动变化，松开后回正。点角色仍可互动，桌面图标优先处理点击。
- 在「设置 → 主题配色」选用 12 套主题，实时更新按钮、卡片和面板。
- 在「设置 → 演出设置」为同一件衣装保存多组动作、表情及语音组合。开启「演出」后，点角色上身会依次播放当前衣装的组合。
- Windows 可分别设置动作、表情、语音与换装的循环间隔。换装和其他循环同时到期时，其他项目使用换装后的素材。开启演出模式后，动作循环按顺序播放当前衣装的演出组。
- 「设置 → 触控菜单」在角色发行包中默认开启，可点击腿部。创意工坊模型默认使用包内可识别的菜单和道具拖拽。开启后可用 LuvPet 菜单。
- 「设置 → ExAPI 本机控制」启用后显示 WebSocket 地址。外部程序可发送气泡、模型、动作、表情、音频和壁纸指令。 [指令与适用范围](docs/FEATURE_COMPARISON.md#exapi-连接与指令)

<details>
<summary>开发与构建</summary>

Windows 构建需要 Windows x64、Python、PyInstaller、解包后的 Windows x64 Electron、构建脚本指定的两份 Live2D 运行库、rcedit 和 Inno Setup。若 Inno Setup 缺简体中文语言文件，从翻译页获取 `ChineseSimplified.isl` 并放入其 `Languages` 目录。[Inno Setup](https://jrsoftware.org/inno-setup/downloads) · [简体中文语言包](https://jrsoftware.org/inno-setup/translations) · [Electron rcedit](https://github.com/electron/rcedit/releases)

```powershell
python -m pip install pyinstaller -r requirements.txt
pwsh -File .\build.ps1 -ElectronDirectory "D:\electron-win32-x64" -ResourceEditor "D:\rcedit-x64.exe" -InnoSetupCompiler "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" -Live2DRuntime "D:\live2d-runtime"
```

Windows 输出为 `dist/LuvPet-Setup.exe`。Android 源码与构建说明位于 [LuvPet 安卓仓库](https://github.com/jiangyunxi222/LuvPet-Android)。第三方组件见 [THIRD_PARTY_NOTICES.txt](panel/THIRD_PARTY_NOTICES.txt)。

启用 Spine 渲染时追加 `-SpineRuntime <目录>`。将 `pixi-spine` 4.0.6 的 `dist/pixi-spine.js` 与 `SPINE-LICENSE` 放在该目录同一级。这个运行库支持 Spine 3.7 JSON，以及 3.8、4.0、4.1 的 JSON 和二进制骨骼。使用 `@pixi-spine/all-3.8` 4.0.6 的 `pixi-spine-3.8.js` 仍可构建仅支持 3.8 的版本。构建校验脚本哈希并保留许可文件。[Pixi Spine](https://github.com/pixijs-userland/spine)

使用已安装在当前用户证书库中的可信代码签名证书时，为构建命令追加 `-SignTool <signtool.exe 路径> -CodeSigningThumbprint <证书指纹>`。脚本会签名应用、辅助程序、安装器和卸载器，并检查公信验证结果。

Windows 与 Android 分别递增各自的发布版本。每次更新末位加一，满十向前进位，例如 `1.0.9` 后为 `1.1.0`。

</details>

角色素材随角色包提供，演示中的角色与游戏素材权利归原权利人。这是同好制作的工具项目。
