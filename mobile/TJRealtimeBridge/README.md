# TJRealtimeBridge 0.1.1 — Theos source

本模块是 source only 的辅助 tweak 源码交付，不会覆盖或重签名 NanFeng / NFAuth 原始 dylib。默认关闭；运行时只在目标类、方法返回类型、参数数量及关键参数类型前缀匹配时安装 Hook。

## 功能

- WebSocket 信令配对（desktop / phone、room、token）。
- WebRTC H.264 视频接收，使用 `RTCCVPixelBuffer` 缓存最新 `CVPixelBuffer`。
- 条件式接入 NanFeng `TWVideoSource.copyLatestPixelBuffer`，并协调 stall / watchdog / reconnect。
- `tj-audio-pcm` DataChannel 接收 48 kHz stereo Float32 PCM，校验 magic、版本、头长度、采样率、帧数和包长度。
- 有界 PCM ring buffer（16,384 stereo frames，约 341 ms），接入 `TWAudioSource.renderFrames:into:channels:` 原音频输出路径。
- WebSocket / ICE 失败时退避重连；桌面端重新加入后重新协商。
- 目标方法不匹配或桥接未启用时，保留原 HLS 路径。

## 构建要求

必须在 macOS 上准备 Theos、iOS SDK、设备 arm64 的兼容 `WebRTC.framework`。将 framework 放到 `mobile/TJRealtimeBridge/vendor/WebRTC.framework`，然后在 `mobile/` 目录执行 `./build-mobile.sh`。当前交付不包含该 framework，也未生成 `.dylib` / `.deb`。

## 设置

安装 `TJRealtimeBridge` 和 `TJRealtimeBridgePrefs` 后，在 iOS 设置中的「图匠实时传输」填写电脑端 WebRTC 面板显示的 IP、端口、房间和配对令牌，默认开关关闭。启用后完全退出并重新打开 TikTok。

## 安全与回滚

- 只建议在可信同一局域网使用，不要把信令端口暴露到公网。
- 保留原始 dylib 备份。若出现崩溃或 Hook 不匹配，关闭设置开关或卸载辅助 tweak。
- 不修改原授权校验逻辑，不绕过授权状态。
- 音频只有在目标 NanFeng 音频路径确实调用相应渲染方法时才可能进入直播上行；必须用真实直播回环验证。
