# 手机端构建

- `TJRealtimeBridge/`：WebRTC 接收与条件式 NanFeng Hook。
- `TJRealtimeBridgePrefs/`：iOS 设置页面。
- 需要 macOS + Theos + iOS SDK + arm64 device `WebRTC.framework`。
- 将 framework 放到 `TJRealtimeBridge/vendor/WebRTC.framework`，运行 `./build-mobile.sh`。
- 当前未编译 `.dylib` / `.deb`；不要把源码当作可安装包。
