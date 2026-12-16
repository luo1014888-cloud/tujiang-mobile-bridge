# 第二轮深度静态分析结论

## A. 视频替换链路

### NanFeng-LIVE Pro

`TWVideoSource` 的 Objective-C 方法元数据确认：

- `loadLANStreamWithURL:completion:` @ `0x80C8`
- `copyLatestPixelBuffer` @ `0x9224`
- `isStalled` @ `0x93E4`
- `startLANWatchdog` @ `0x9454`
- `watchdogTick` @ `0x96B8`
- `enterStallState` @ `0x9704`
- `exitStallState` @ `0x9960`
- `reconnectTick` @ `0x9ABC`
- `reconnectLANStream` @ `0x9B30`

实例 ivar 结构确认 `_player`、`_item`、`_output`、`_isLAN`、`_lanURL`、`_lastFrameAt`、`_watchdog`、`_reconnect`、`_cachedBuffer`、`_lock`、`_loadGeneration` 都存在。

`copyLatestPixelBuffer` 从缓存中取出最新 `CVPixelBuffer`，并通过锁保护；`TWCaptureProxy` 的 `renderReplacementIntoHostSampleBuffer:` 路径会调用 `TWFrameComposer` 将替换图像合成到宿主 sample buffer。该链路是现有 HLS 摄像头替换的主要可复用入口。

### 风险点

`TWVideoSource` 自己维护 `_lastFrameAt`、`_stallDetected`、`_watchdog` 和 `_reconnect`。未来 WebRTC 解码帧必须同步更新帧时间并协调 watchdog，否则 WebRTC 正常输出时仍可能被旧 HLS watchdog 判定为停帧。

## B. 音频注入链路

### 已确认的 AudioUnit interpose

NanFeng Mach-O 存在 `__DATA,__interpose`，大小 0x20，包含两组 interpose pair。关键回调地址：

- `0xCC1C`：AudioUnitRender 替换回调。它先调用原始 `AudioUnitRender`，再在符合 bus、状态、缓冲区格式和授权条件时调用 `TWAudioInjectRenderInto`。
- `0xD060`：AudioUnitSetProperty 替换回调。它追踪相关 AudioUnit 的 render callback 属性/实例状态。

`TWAudioInjectRenderInto` 会读取 `TWAudioSource` 的 ring buffer，并通过 `TWAudioMixFloat` / `TWAudioMixInt16` 与宿主音频 buffer 混合。实际混音受 `TWAudioInjectSetEnabled`、`TWStartupSafeMode`、wet ratio 和音频格式条件约束。

### PCM 输入接口

`TWAudioSource` 方法元数据确认：

- `configureSampleRate:channels:` @ `0xB2AC`
- `resetRingWithSampleRate:channels:` @ `0xB420`
- `enqueueSampleBuffer:generation:` @ `0xBFDC`
- `renderFrames:into:channels:` @ `0xC188`

ivars：

- `_ringRef` offset 0x08
- `_writeFrame` offset 0x10
- `_readFrame` offset 0x18
- `_channels` offset 0x20
- `_sampleRate` offset 0x28
- `_readyFlag` offset 0x3C
- `_generation` offset 0x40

入队方法会检查 generation 与当前 `_generation` 一致、ring buffer 存在、通道数为 2，并按每帧 8 字节的双声道 float32 数据拷贝。读取方法从 ring buffer 拉取帧，不足部分补零。因此 WebRTC Opus 必须先解码为 48kHz stereo float32 PCM，并以 10ms 左右的小块连续入队，不能直接把 Opus 包当作 PCM 传入。

### NFAuth 音频路径的风险

`NFAuth` 的 `_lan_load_audio` 调用 `TWAudioSource loadAudioAtPath:`，`_lan_sync_speaker` 根据 `TWSettings.enabled` 和 `audioEnabled` 决定是否执行 `setSpeakerPlaybackEnabled:path:`。这是一条独立于 `TWVideoSource` 的音频源加载路径。LAN 视频帧就绪后仍可能出现音频 decoder 未就绪，所以必须分别验证：

1. HLS/URL 资源是否有可读音轨；
2. `TWAudioSource.isReady` 是否变为 true；
3. AudioUnitRender interpose 是否有调用计数；
4. `TWAudioInjectRenderInto` 是否实际取到 PCM 帧；
5. TikTok 直播端是否真正收到声音。

`TWAudioInjectIsInstalled` 返回 0，`TWAudioTapEnsureInstalled` 为空实现，`TWAudioTapUnitCount` 返回 0，属于旧 AudioTap 状态路径，不能单独用来判定 AudioUnit interpose 状态。

## C. NFAuth Hook 初始化

`NFLanInitialize` 会尝试定位 NanFeng/TikTok 宿主类和 `cardWithRows:`、`buildSourcePage` selector，并通过 `method_setImplementation` 安装替换实现。宿主类未加载时会安排 1 秒后重试，计数上限为 3600 次。

静态检查发现：类存在但最终 Hook 校验失败时，失败分支会记录日志并继续 LAN 线程流程；该分支没有看到与“类尚未加载”分支同样明确的定时重试。建议在新 helper 中增加：

- 每个 selector 独立状态；
- 原 IMP、replacement IMP、安装后 IMP 三方核对；
- 失败原因和目标 image path；
- 有上限的 1 秒/2 秒/5 秒退避重试；
- 已成功项幂等跳过，防止重复 Hook。

## D. 推荐下一步改造顺序

1. 先用 `TJMobileProbe` 在真实 iPhone 上确认当前 HLS 视频帧、替换帧计数、AudioUnit interpose 计数和 `TWAudioSource.isReady`。
2. 修正 NFAuth 的 Hook 失败重试和状态诊断；不直接覆盖原始授权逻辑。
3. 在手机端新增 WebRTC 接收器，H.264 解码输出 `CVPixelBuffer`，接入 `TWVideoSource` 缓存/时间戳状态。
4. Opus 解码成 48kHz stereo float32 PCM，以短块创建 `CMSampleBuffer`，用当前 generation 入 `TWAudioSource.enqueueSampleBuffer:generation:`。
5. 加入 HLS/WebRTC 模式互斥，防止两种源同时写同一个视频/音频状态。
6. 在设备上测端到端延迟、丢帧、AudioUnit 混音计数和 TikTok 实际上行声音。

**本轮没有写回或修改原始 Mach-O 文件。** 以上是从实际二进制结构和反汇编得到的可复核结论。
