#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import <QuartzCore/QuartzCore.h>
#import <os/lock.h>
#import <string.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <arpa/inet.h>
#import <unistd.h>
#include <atomic>
#include <math.h>
#import <substrate.h>
#import <WebRTC/WebRTC.h>
#import <WebRTC/RTCSSLAdapter.h>
#import <WebRTC/RTCCVPixelBuffer.h>
#import "TJPCMQueue.h"

// CI 上的旧版 Theos SDK 头文件缺少 iOS 13+ 的心跳选择器声明，运行时方法本身存在；
// 这里补一条类别声明让编译通过，不改变任何调用行为（TikTok 运行环境均高于 iOS 13）。
@interface NSURLSessionWebSocketTask (TJPingShim)
- (void)sendPingWithCompletionHandler:(void (^)(NSError *error))completionHandler;
@end

static NSString *const kTJStatusNotification = @"cn.tujiang.realtimebridge.status";
static NSString *const kTJPrefsSuite = @"cn.tujiang.realtimebridge";
static RTC_OBJC_TYPE(RTCPeerConnectionFactory) *gFactory;
static RTC_OBJC_TYPE(RTCPeerConnection) *gPeer;
static RTC_OBJC_TYPE(RTCVideoTrack) *gVideoTrack;
static RTC_OBJC_TYPE(RTCDataChannel) *gAudioChannel;
static NSURLSession *gSession;
static NSURLSessionWebSocketTask *gSocket;
static CVPixelBufferRef gLatestPixelBuffer = NULL;
static CFTimeInterval gLatestFrameTime = 0;
static os_unfair_lock gFrameLock = OS_UNFAIR_LOCK_INIT;
static std::atomic_bool gEnabled{false};
static std::atomic_bool gConnected{false};
static BOOL gVideoHooksInstalled = NO;
static BOOL gAudioHookInstalled = NO;
static NSUInteger gHookRetry = 0;
static NSUInteger gReconnectAttempt = 0;
static uint64_t gReconnectGeneration = 0;
static BOOL gBridgeStartAttempted = NO;
static std::atomic<uint64_t> gVideoFrames{0};
static std::atomic<uint64_t> gAudioPackets{0};
static std::atomic<uint64_t> gAudioBytes{0};
static float gAudioGain = 1.0f;
static dispatch_queue_t gStateQueue;

static CVPixelBufferRef (*origCopyLatestPixelBuffer)(id, SEL) = NULL;
static BOOL (*origIsStalled)(id, SEL) = NULL;
static void (*origReconnectLANStream)(id, SEL) = NULL;
static void (*origWatchdogTick)(id, SEL) = NULL;
static void (*origReconnectTick)(id, SEL) = NULL;
static uint32_t (*origRenderFrames)(id, SEL, uint32_t, float *, uint32_t) = NULL;

static double TJLatestFrameAgeMs(void) {
    double age = -1.0;
    os_unfair_lock_lock(&gFrameLock);
    if (gLatestFrameTime > 0) age = (CACurrentMediaTime() - gLatestFrameTime) * 1000.0;
    os_unfair_lock_unlock(&gFrameLock);
    return age;
}

// ============ 电脑端自动发现（TJ-BRIDGE/1） ============
// 手机广播 "TJBRIDGE\t<版本>" 到 UDP 18082，电脑端配对服务单播回 JSON：
// { protocol, name, running, host, httpPort, webrtcPort, room, token }
static NSMutableDictionary *gLastBridgeInfo = nil;
static CFAbsoluteTime gLastBridgeInfoAt = 0;
static const NSTimeInterval TJBridgeInfoMaxAge = 60.0;

static NSDictionary *TJDiscoverBridgeOnce(NSTimeInterval timeoutSeconds) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return nil;
    int broadcast = 1;
    setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &broadcast, sizeof(broadcast));
    struct timeval tv;
    tv.tv_sec = (int)timeoutSeconds;
    tv.tv_usec = (int)((timeoutSeconds - (NSTimeInterval)tv.tv_sec) * 1e6);
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    const char *probe = "TJBRIDGE\t1";
    struct sockaddr_in dest;
    memset(&dest, 0, sizeof(dest));
    dest.sin_family = AF_INET;
    dest.sin_port = htons(18082);
    dest.sin_addr.s_addr = INADDR_BROADCAST;
    sendto(fd, probe, strlen(probe), 0, (struct sockaddr *)&dest, sizeof(dest));
    char buffer[4096];
    struct sockaddr_in from;
    socklen_t fromLen = sizeof(from);
    ssize_t received = recvfrom(fd, buffer, sizeof(buffer) - 1, 0, (struct sockaddr *)&from, &fromLen);
    close(fd);
    if (received <= 0) return nil;
    NSData *data = [NSData dataWithBytes:buffer length:(NSUInteger)received];
    NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![json isKindOfClass:NSDictionary.class]) return nil;
    if (![json[@"protocol"] isKindOfClass:NSString.class] || ![json[@"protocol"] isEqualToString:@"TJ-BRIDGE/1"]) return nil;
    return json;
}

// 带缓存的发现：60 秒内的探测结果直接复用；最多 attempts 次，每次间隔 interval 秒。
static NSDictionary *TJDiscoverBridge(NSUInteger attempts, NSTimeInterval timeoutSeconds, NSTimeInterval intervalSeconds) {
    os_unfair_lock_lock(&gFrameLock);
    NSDictionary *cached = (gLastBridgeInfo && (CACurrentMediaTime() - gLastBridgeInfoAt) < TJBridgeInfoMaxAge) ? gLastBridgeInfo : nil;
    os_unfair_lock_unlock(&gFrameLock);
    if (cached) return cached;
    for (NSUInteger i = 0; i < attempts; i++) {
        NSDictionary *info = TJDiscoverBridgeOnce(timeoutSeconds);
        if (info) {
            // 只缓存"WebRTC 已开启"的应答：未开启时保持过期快进，电脑端一开就能连上。
            if ([info[@"running"] boolValue]) {
                os_unfair_lock_lock(&gFrameLock);
                gLastBridgeInfo = [info mutableCopy];
                gLastBridgeInfoAt = CACurrentMediaTime();
                os_unfair_lock_unlock(&gFrameLock);
            }
            return info;
        }
        if (i + 1 < attempts) usleep((useconds_t)(intervalSeconds * 1e6));
    }
    return nil;
}

static void TJStatus(NSString *message) {
    NSDictionary *info = @{
        @"message": message ?: @"",
        @"enabled": @(gEnabled.load()),
        @"connected": @(gConnected.load()),
        @"videoFrames": @(gVideoFrames.load()),
        @"audioPackets": @(gAudioPackets.load()),
        @"audioBytes": @(gAudioBytes.load()),
        @"audioReadFrames": @(TJPCMQueueReadFrames()),
        @"audioDroppedFrames": @(TJPCMQueueDroppedFrames()),
        @"lastFrameAgeMs": @(TJLatestFrameAgeMs())
    };
    [[NSNotificationCenter defaultCenter] postNotificationName:kTJStatusNotification object:nil userInfo:info];
    NSLog(@"[TJRealtimeBridge] %@", message ?: @"");
}

static BOOL TJFrameIsFresh(void) {
    BOOL fresh = NO;
    os_unfair_lock_lock(&gFrameLock);
    fresh = gEnabled && gConnected && gLatestPixelBuffer && gLatestFrameTime > 0 && (CACurrentMediaTime() - gLatestFrameTime) < 0.35;
    os_unfair_lock_unlock(&gFrameLock);
    return fresh;
}

static CVPixelBufferRef TJCopyFreshPixelBuffer(void) {
    CVPixelBufferRef result = NULL;
    os_unfair_lock_lock(&gFrameLock);
    if (gEnabled && gConnected && gLatestPixelBuffer && gLatestFrameTime > 0 && (CACurrentMediaTime() - gLatestFrameTime) < 0.35) {
        result = CVPixelBufferRetain(gLatestPixelBuffer);
    }
    os_unfair_lock_unlock(&gFrameLock);
    return result;
}

static CVPixelBufferRef TJHookCopyLatestPixelBuffer(id self, SEL _cmd) {
    CVPixelBufferRef latest = TJCopyFreshPixelBuffer();
    if (latest) return latest;
    return origCopyLatestPixelBuffer ? origCopyLatestPixelBuffer(self, _cmd) : NULL;
}

static BOOL TJHookIsStalled(id self, SEL _cmd) {
    if (TJFrameIsFresh()) return NO;
    return origIsStalled ? origIsStalled(self, _cmd) : YES;
}

static void TJHookReconnectLANStream(id self, SEL _cmd) {
    if (TJFrameIsFresh()) return;
    if (origReconnectLANStream) origReconnectLANStream(self, _cmd);
}

static void TJHookWatchdogTick(id self, SEL _cmd) {
    if (TJFrameIsFresh()) return;
    if (origWatchdogTick) origWatchdogTick(self, _cmd);
}

static void TJHookReconnectTick(id self, SEL _cmd) {
    if (TJFrameIsFresh()) return;
    if (origReconnectTick) origReconnectTick(self, _cmd);
}

static uint32_t TJHookRenderFrames(id self, SEL _cmd, uint32_t frames, float *buffer, uint32_t channels) {
    uint32_t baseFrames = origRenderFrames ? origRenderFrames(self, _cmd, frames, buffer, channels) : 0;
    if (baseFrames > frames) baseFrames = frames;
    if (gEnabled && gConnected && buffer && channels == 2) {
        if (baseFrames < frames) memset(buffer + (baseFrames * channels), 0, (frames - baseFrames) * channels * sizeof(float));
        uint32_t mixed = TJPCMQueueMixInto(buffer, frames, channels, gAudioGain);
        if (mixed > baseFrames) baseFrames = mixed;
    }
    return baseFrames;
}

static BOOL TJValidateMethod(Method method, unsigned int argumentCount, char returnPrefix, NSDictionary<NSNumber *, NSString *> *argumentPrefixes) {
    if (!method || method_getNumberOfArguments(method) != argumentCount) return NO;
    char *returnType = method_copyReturnType(method);
    BOOL ok = returnType && returnType[0] == returnPrefix;
    if (returnType) free(returnType);
    if (!ok) return NO;
    for (NSNumber *index in argumentPrefixes) {
        unsigned int position = index.unsignedIntValue;
        if (position >= argumentCount) return NO;
        char *argumentType = method_copyArgumentType(method, position);
        NSString *expected = argumentPrefixes[index];
        BOOL matches = argumentType && expected.length && argumentType[0] == [expected characterAtIndex:0];
        if (argumentType) free(argumentType);
        if (!matches) return NO;
    }
    return YES;
}

static void TJInstallHooks(void) {
    Class videoClass = objc_getClass("TWVideoSource");
    Class audioClass = objc_getClass("TWAudioSource");
    BOOL videoReady = gVideoHooksInstalled;
    BOOL audioReady = gAudioHookInstalled;
    if (!videoReady && videoClass) {
        Method copyMethod = class_getInstanceMethod(videoClass, sel_registerName("copyLatestPixelBuffer"));
        Method stallMethod = class_getInstanceMethod(videoClass, sel_registerName("isStalled"));
        Method reconnectMethod = class_getInstanceMethod(videoClass, sel_registerName("reconnectLANStream"));
        Method watchdogMethod = class_getInstanceMethod(videoClass, sel_registerName("watchdogTick"));
        Method reconnectTickMethod = class_getInstanceMethod(videoClass, sel_registerName("reconnectTick"));
        if (TJValidateMethod(copyMethod, 2, '^', @{@0: @"@", @1: @":"}) && TJValidateMethod(stallMethod, 2, 'B', @{@0: @"@", @1: @":"}) && TJValidateMethod(reconnectMethod, 2, 'v', @{@0: @"@", @1: @":"}) && TJValidateMethod(watchdogMethod, 2, 'v', @{@0: @"@", @1: @":"}) && TJValidateMethod(reconnectTickMethod, 2, 'v', @{@0: @"@", @1: @":"})) {
            MSHookMessageEx(videoClass, sel_registerName("copyLatestPixelBuffer"), (IMP)TJHookCopyLatestPixelBuffer, (IMP *)&origCopyLatestPixelBuffer);
            MSHookMessageEx(videoClass, sel_registerName("isStalled"), (IMP)TJHookIsStalled, (IMP *)&origIsStalled);
            MSHookMessageEx(videoClass, sel_registerName("reconnectLANStream"), (IMP)TJHookReconnectLANStream, (IMP *)&origReconnectLANStream);
            MSHookMessageEx(videoClass, sel_registerName("watchdogTick"), (IMP)TJHookWatchdogTick, (IMP *)&origWatchdogTick);
            MSHookMessageEx(videoClass, sel_registerName("reconnectTick"), (IMP)TJHookReconnectTick, (IMP *)&origReconnectTick);
            gVideoHooksInstalled = YES;
            videoReady = YES;
            TJStatus(@"TWVideoSource 三个视频方法已通过签名核验并挂接。");
        } else {
            TJStatus(@"TWVideoSource 方法签名不匹配，视频 Hook 未安装；原有 HLS 保持不变。");
        }
    }
    if (!audioReady && audioClass) {
        Method renderMethod = class_getInstanceMethod(audioClass, sel_registerName("renderFrames:into:channels:"));
        if (TJValidateMethod(renderMethod, 5, 'I', @{@0: @"@", @1: @":", @2: @"I", @3: @"^", @4: @"I"})) {
            MSHookMessageEx(audioClass, sel_registerName("renderFrames:into:channels:"), (IMP)TJHookRenderFrames, (IMP *)&origRenderFrames);
            gAudioHookInstalled = YES;
            audioReady = YES;
            TJStatus(@"TWAudioSource PCM render 方法已通过签名核验并挂接。");
        } else {
            TJStatus(@"TWAudioSource PCM 方法签名不匹配，PCM 混音 Hook 未安装。");
        }
    }
    if ((!videoReady || !audioReady) && gHookRetry++ < 120) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ TJInstallHooks(); });
    } else if (videoReady && audioReady) {
        TJStatus(@"宿主视频/音频方法签名核验通过，实时桥接 Hook 已安装。");
        if (!gBridgeStartAttempted) {
            gBridgeStartAttempted = YES;
            dispatch_async(dispatch_get_main_queue(), ^{
                Class bridgeClass = objc_getClass("TJRealtimeBridge");
                SEL sharedSelector = sel_registerName("shared");
                if (bridgeClass && class_respondsToSelector(object_getClass(bridgeClass), sharedSelector)) {
                    id bridge = ((id (*)(id, SEL))objc_msgSend)((id)bridgeClass, sharedSelector);
                    SEL startSelector = sel_registerName("start");
                    if ([bridge respondsToSelector:startSelector]) ((void (*)(id, SEL))objc_msgSend)(bridge, startSelector);
                }
            });
        }
    } else {
        TJStatus(@"宿主 Hook 未完整安装；保持原始 HLS/音频路径，不启用 WebRTC 替换。");
    }
}

@interface TJRealtimeBridge : NSObject <RTC_OBJC_TYPE(RTCVideoRenderer), RTC_OBJC_TYPE(RTCPeerConnectionDelegate), RTC_OBJC_TYPE(RTCDataChannelDelegate)>
@property(nonatomic, strong) RTC_OBJC_TYPE(RTCVideoTrack) *remoteVideoTrack;
@property(nonatomic, strong) RTC_OBJC_TYPE(RTCDataChannel) *audioChannel;
@property(nonatomic, strong) RTC_OBJC_TYPE(RTCPeerConnection) *peer;
@property(nonatomic, strong) NSURLSessionWebSocketTask *socket;
@property(nonatomic, copy) NSString *host;
@property(nonatomic, copy) NSString *room;
@property(nonatomic, copy) NSString *token;
@property(nonatomic) NSInteger port;
@property(nonatomic, strong) NSMutableArray<RTCIceCandidate *> *pendingCandidates;
@property(nonatomic, strong) dispatch_source_t pingTimer;
@property(nonatomic, assign) NSUInteger missedPongs;
@property(nonatomic, assign) uint64_t offerWatchdogGeneration;
@property(nonatomic, assign) BOOL discoveryInFlight;
+ (instancetype)shared;
- (void)start;
- (void)stop;
- (void)scheduleReconnect;
- (void)handleTransportFailure:(NSError *)error;
- (void)resetPeerConnection;
- (void)connectWithStoredParams;
- (void)connectWebSocket;
- (void)applyBridgeInfo:(NSDictionary *)info;
- (void)startPingTimer;
- (void)stopPingTimer;
@end

@implementation TJRealtimeBridge
+ (instancetype)shared { static TJRealtimeBridge *v; static dispatch_once_t once; dispatch_once(&once, ^{ v = [TJRealtimeBridge new]; }); return v; }

- (void)start {
    if (self.socket || self.peer || self.discoveryInFlight) return;
    NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:kTJPrefsSuite];
    self.host = [prefs stringForKey:@"host"] ?: @"";
    self.room = [prefs stringForKey:@"room"] ?: @"";
    self.token = [prefs stringForKey:@"token"] ?: @"";
    self.port = [prefs integerForKey:@"port"] ?: 8766;
    gAudioGain = (float)MAX(0.0, MIN(2.0, [prefs objectForKey:@"audioGain"] ? [prefs floatForKey:@"audioGain"] : 1.0));
    // 裸 dylib 注入用户装不了设置页 deb：支持把 tjbridge.plist 放进 TikTok Documents 目录覆盖配置。
    // 文件里出现哪个键就同步哪个键到偏好域，其余键保持原有值；不放文件则行为完全不变。
    NSString *tjDocs = [NSSearchPathForDirectoriesInDomains(NSDocumentDirectory, NSUserDomainMask, YES) firstObject];
    NSDictionary *tjOverride = [NSDictionary dictionaryWithContentsOfFile:[tjDocs stringByAppendingPathComponent:@"tjbridge.plist"]];
    if (tjOverride.count > 0) {
        if (tjOverride[@"enabled"] != nil) [prefs setBool:[tjOverride[@"enabled"] boolValue] forKey:@"enabled"];
        if (tjOverride[@"autoDiscovery"] != nil) [prefs setBool:[tjOverride[@"autoDiscovery"] boolValue] forKey:@"autoDiscovery"];
        if ([tjOverride[@"host"] length] > 0) [prefs setObject:[NSString stringWithFormat:@"%@", tjOverride[@"host"]] forKey:@"host"];
        if ([tjOverride[@"room"] length] > 0) [prefs setObject:[NSString stringWithFormat:@"%@", tjOverride[@"room"]] forKey:@"room"];
        if ([tjOverride[@"token"] length] > 0) [prefs setObject:[NSString stringWithFormat:@"%@", tjOverride[@"token"]] forKey:@"token"];
        if ([tjOverride[@"port"] respondsToSelector:@selector(integerValue)] && [tjOverride[@"port"] integerValue] > 0) [prefs setInteger:[tjOverride[@"port"] integerValue] forKey:@"port"];
        if ([tjOverride[@"audioGain"] respondsToSelector:@selector(floatValue)]) [prefs setFloat:(float)MAX(0.0, MIN(2.0, [tjOverride[@"audioGain"] floatValue])) forKey:@"audioGain"];
        TJStatus(@"已从 Documents/tjbridge.plist 同步桥接配置。");
    }
    // 裸 dylib 注入用户既装不了设置页 deb，也未必能往 Documents 放文件：
    // 偏好域里从未写过 enabled（全新环境）时默认启用；想关闭就从注入列表移除本 dylib，
    // 或放一个 enabled=false 的 tjbridge.plist。显式配置过则完全尊重配置值。
    if ([prefs objectForKey:@"enabled"] == nil) {
        [prefs setBool:YES forKey:@"enabled"];
        TJStatus(@"未检测到桥接配置，默认启用实时桥接；发现电脑端后自动建连。");
    }
    if (![prefs boolForKey:@"enabled"]) {
        TJStatus(@"WebRTC 未启用；原有 HLS 模式不受影响。");
        return;
    }
    gEnabled = YES;
    // 弱链接 WebRTC.framework：TikTok 本体并未内置该 framework，若强链接会在
    // dyld 阶段直接终止进程（Library not loaded）。改为 -weak_framework 后，
    // framework 缺失时 ObjC 类不会注册，这里探测到就转 HLS 兼容助手模式：
    // 南风面板没有 LAN 主机配置入口，dylib-only 安装也装不了设置页 deb，
    // 因此由本桥代写南风 LAN 配置（自动发现或 tjbridge.plist 的 lanHost），
    // 让南风 HLS 拉流能连上电脑端。
    if (NSClassFromString(@"RTCPeerConnectionFactory") == nil) {
        gEnabled = NO;
        TJStatus(@"TikTok 未内置 WebRTC.framework；转 HLS 兼容模式，正在为南风配置电脑端地址…");
        NSDictionary *fallbackOverride = tjOverride ?: @{};
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            [self configureNanFengLanFallbackWithOverride:fallbackOverride];
        });
        return;
    }
    TJPCMQueueReset();
    if (!gFactory) {
        RTCInitializeSSL();
        gFactory = [[RTC_OBJC_TYPE(RTCPeerConnectionFactory) alloc] init];
    }
    // 自动发现（默认开启）：广播探测电脑端 → 拿到最新 room/token → 自动建连。
    // 发现失败时回退到本地手动填写的参数，保持旧行为可用。
    BOOL autoDiscovery = [prefs objectForKey:@"autoDiscovery"] ? [prefs boolForKey:@"autoDiscovery"] : YES;
    if (autoDiscovery) {
        self.discoveryInFlight = YES;
        TJStatus(@"正在自动发现电脑端（TJ-BRIDGE 探测）…");
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSDictionary *info = TJDiscoverBridge(3, 2.0, 1.5);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!self) return;
                self.discoveryInFlight = NO;
                if (!gEnabled) return;
                if (info && [info[@"host"] length] > 0) {
                    [self applyBridgeInfo:info];
                } else {
                    TJStatus(@"自动发现未命中，尝试使用手动填写的配对参数。");
                    [self connectWithStoredParams];
                }
            });
        });
    } else {
        [self connectWithStoredParams];
    }
}

// 用探测到的 TJ-BRIDGE 信息刷新参数并写回设置（下次手动模式也能直接用），然后建连。
- (void)applyBridgeInfo:(NSDictionary *)info {
    NSString *host = [NSString stringWithFormat:@"%@", info[@"host"] ?: @""];
    NSInteger webrtcPort = [info[@"webrtcPort"] isKindOfClass:NSNumber.class] ? [info[@"webrtcPort"] intValue] : 8766;
    NSString *room = [NSString stringWithFormat:@"%@", info[@"room"] ?: @""];
    NSString *token = [NSString stringWithFormat:@"%@", info[@"token"] ?: @""];
    BOOL running = [info[@"running"] boolValue];
    if (host.length == 0 || !running || room.length == 0 || token.length == 0) {
        TJStatus(@"电脑端已发现，但 WebRTC 低延迟模式尚未开启；稍后自动重试。");
        NSError *error = [NSError errorWithDomain:@"TJRealtimeBridge" code:404 userInfo:@{NSLocalizedDescriptionKey: @"电脑端 WebRTC 未开启"}];
        [self handleTransportFailure:error];
        return;
    }
    self.host = host;
    self.port = webrtcPort;
    self.room = room;
    self.token = token;
    // 写回设置：设置页可见最新配对信息，重启宿主后仍可用。
    NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:kTJPrefsSuite];
    [prefs setObject:host forKey:@"host"];
    [prefs setInteger:webrtcPort forKey:@"port"];
    [prefs setObject:room forKey:@"room"];
    [prefs setObject:token forKey:@"token"];
    TJStatus([NSString stringWithFormat:@"已发现电脑端 %@（%@），WebRTC 配对信息已自动同步。", info[@"name"] ?: @"", host]);
    [self connectWebSocket];
}

// HLS 兼容助手：本机 TikTok 无 WebRTC.framework 时，由本桥负责把电脑地址
// 写进南风的 LAN 偏好（com.dayulive.videosource.lan / dy.lan.host），
// 南风的看门狗/重连逻辑读到新地址后会自动建立 HLS 拉流。
// 地址来源优先级：tjbridge.plist 的 lanHost（IP:端口）> UDP 自动发现。
- (void)configureNanFengLanFallbackWithOverride:(NSDictionary *)tjOverride {
    NSString *lanHost = [NSString stringWithFormat:@"%@", tjOverride[@"lanHost"] ?: @""];
    lanHost = [lanHost stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    if (lanHost.length == 0) {
        NSDictionary *info = TJDiscoverBridge(3, 2.0, 1.5);
        NSString *host = [NSString stringWithFormat:@"%@", info[@"host"] ?: @""];
        NSInteger httpPort = [info[@"httpPort"] respondsToSelector:@selector(integerValue)] ? [info[@"httpPort"] integerValue] : 8765;
        if (host.length > 0 && httpPort > 0) lanHost = [NSString stringWithFormat:@"%@:%ld", host, (long)httpPort];
    }
    if (lanHost.length == 0) {
        TJStatus(@"未发现电脑端；可在 TikTok Documents/tjbridge.plist 写 lanHost=电脑IP:8765 后重启。");
        return;
    }
    NSUserDefaults *lanPrefs = [[NSUserDefaults alloc] initWithSuiteName:@"com.dayulive.videosource.lan"];
    NSString *oldHost = [lanPrefs stringForKey:@"dy.lan.host"] ?: @"";
    if (![oldHost isEqualToString:lanHost]) {
        [lanPrefs setObject:lanHost forKey:@"dy.lan.host"];
        TJStatus([NSString stringWithFormat:@"已为南风写入 LAN 主机 %@，HLS 拉流将自动连上电脑端。", lanHost]);
    } else {
        TJStatus([NSString stringWithFormat:@"南风 LAN 主机已配置为 %@，等待 HLS 拉流建立。", lanHost]);
    }
}

- (void)connectWithStoredParams {
    if (!gEnabled) return;
    if (!self.host.length || !self.room.length || !self.token.length) {
        TJStatus(@"配对参数不完整：请开启电脑端 WebRTC 低延迟模式（自动发现），或在设置中手动填写。");
        [self scheduleReconnect];
        return;
    }
    [self connectWebSocket];
}

- (void)connectWebSocket {
    if (!gEnabled || self.socket) return;
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"ws://%@:%ld/signal", self.host, (long)self.port]];
    if (!url) { gEnabled = NO; TJStatus(@"WebRTC 信令地址无效。"); return; }
    gSession = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    self.socket = [gSession webSocketTaskWithURL:url];
    gSocket = self.socket;
    [self.socket resume];
    [self receiveNextMessage];
    [self sendJSON:@{@"type": @"join", @"role": @"phone", @"room": self.room, @"token": self.token}];
    [self startPingTimer];
    TJStatus(@"正在连接电脑端 WebRTC 信令服务…");
}

// 心跳：每 10 秒 ping 一次，连续 2 次失败视为死链，立即走重连（避免休眠/切网后长时间挂死）。
- (void)startPingTimer {
    [self stopPingTimer];
    self.missedPongs = 0;
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(timer, dispatch_walltime(NULL, 0), 10.0 * NSEC_PER_SEC, 2.0 * NSEC_PER_SEC);
    __weak TJRealtimeBridge *weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        if (!gEnabled) return;
        NSURLSessionWebSocketTask *socket = weakSelf.socket;
        if (!socket) return;
        __strong TJRealtimeBridge *strongSelf = weakSelf;
        if (!strongSelf) return;
        [socket sendPingWithCompletionHandler:^(NSError *error) {
            __strong TJRealtimeBridge *strongSelf = weakSelf;
            if (!strongSelf || strongSelf.socket != socket) return;
            if (error) {
                strongSelf.missedPongs += 1;
                if (strongSelf.missedPongs >= 2) {
                    TJStatus(@"信令心跳连续失败，判定电脑端链路已断。");
                    [strongSelf handleTransportFailure:error];
                }
            } else {
                strongSelf.missedPongs = 0;
            }
        }];
    });
    self.pingTimer = timer;
    dispatch_resume(timer);
}

- (void)stopPingTimer {
    if (self.pingTimer) {
        dispatch_source_cancel(self.pingTimer);
        self.pingTimer = nil;
    }
    self.missedPongs = 0;
}

- (void)resetPeerConnection {
    gConnected = NO;
    RTC_OBJC_TYPE(RTCPeerConnection) *oldPeer = self.peer;
    self.peer = nil;
    gPeer = nil;
    [self.remoteVideoTrack removeRenderer:self];
    self.remoteVideoTrack = nil;
    [self.audioChannel close];
    self.audioChannel = nil;
    [oldPeer close];
    TJPCMQueueReset();
}

- (void)stop {
    gEnabled = NO;
    gReconnectGeneration += 1;
    gReconnectAttempt = 0;
    [self stopPingTimer];
    [self resetPeerConnection];
    NSURLSessionWebSocketTask *oldSocket = self.socket;
    self.socket = nil;
    gSocket = nil;
    [oldSocket cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
    os_unfair_lock_lock(&gFrameLock);
    CVPixelBufferRef oldFrame = gLatestPixelBuffer;
    gLatestPixelBuffer = NULL;
    gLatestFrameTime = 0;
    os_unfair_lock_unlock(&gFrameLock);
    if (oldFrame) CVPixelBufferRelease(oldFrame);
    TJStatus(@"WebRTC 已停止，原有 HLS 接收路径恢复优先。");
}

- (void)scheduleReconnect {
    if (!gEnabled) return;
    NSUInteger attempt = MIN(gReconnectAttempt++, 4);
    uint64_t generation = ++gReconnectGeneration;
    NSTimeInterval delay = MIN(15.0, pow(2.0, (double)attempt));
    __weak TJRealtimeBridge *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        __strong TJRealtimeBridge *strongSelf = weakSelf;
        if (!strongSelf || !gEnabled || generation != gReconnectGeneration) return;
        NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:kTJPrefsSuite];
        if (![prefs boolForKey:@"enabled"]) { [strongSelf stop]; return; }
        [strongSelf start];
    });
}

- (void)handleTransportFailure:(NSError *)error {
    if (!gEnabled) return;
    [self stopPingTimer];
    NSURLSessionWebSocketTask *oldSocket = self.socket;
    self.socket = nil;
    gSocket = nil;
    [self resetPeerConnection];
    [oldSocket cancelWithCloseCode:NSURLSessionWebSocketCloseCodeGoingAway reason:nil];
    TJStatus([NSString stringWithFormat:@"WebRTC 连接中断：%@；正在自动重连。", error.localizedDescription ?: @"连接已关闭"]);
    [self scheduleReconnect];
}

- (void)sendJSON:(NSDictionary *)dictionary {
    NSURLSessionWebSocketTask *socket = self.socket;
    if (!socket) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dictionary options:0 error:nil];
    if (!data) return;
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    __weak TJRealtimeBridge *weakSelf = self;
    [socket sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:text] completionHandler:^(NSError *error) {
        __strong TJRealtimeBridge *strongSelf = weakSelf;
        if (error && strongSelf.socket == socket) [strongSelf handleTransportFailure:error];
    }];
}

- (void)receiveNextMessage {
    NSURLSessionWebSocketTask *socket = self.socket;
    if (!socket) return;
    __weak TJRealtimeBridge *weakSelf = self;
    [socket receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
        __strong TJRealtimeBridge *strongSelf = weakSelf;
        if (!strongSelf || strongSelf.socket != socket) return;
        if (error) { [strongSelf handleTransportFailure:error]; return; }
        if (message.type == NSURLSessionWebSocketMessageTypeString) {
            NSData *data = [message.string dataUsingEncoding:NSUTF8StringEncoding];
            NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([json isKindOfClass:NSDictionary.class]) [strongSelf handleSignal:json];
        }
        if (strongSelf.socket == socket) [strongSelf receiveNextMessage];
    }];
}

- (void)handleSignal:(NSDictionary *)message {
    NSString *type = message[@"type"];
    if ([type isEqualToString:@"peer-ready"]) {
        TJStatus(@"电脑端已就绪，等待 WebRTC Offer。");
        // Offer 看门狗：6 秒内没收到 Offer（电脑端可能停在旧会话），重走连接流程。
        __weak TJRealtimeBridge *weakSelf = self;
        uint64_t generation = ++self.offerWatchdogGeneration;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(6 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            __strong TJRealtimeBridge *strongSelf = weakSelf;
            if (!strongSelf || !gEnabled || generation != strongSelf.offerWatchdogGeneration) return;
            if (!strongSelf.peer) {
                TJStatus(@"等待电脑端 Offer 超时，重新连接信令。");
                NSError *error = [NSError errorWithDomain:@"TJRealtimeBridge" code:408 userInfo:@{NSLocalizedDescriptionKey: @"Offer 等待超时"}];
                [strongSelf handleTransportFailure:error];
            }
        });
        return;
    }
    if ([type isEqualToString:@"offer"]) {
        NSString *sdp = message[@"sdp"];
        if (![sdp isKindOfClass:NSString.class] || sdp.length > 60000) return;
        self.offerWatchdogGeneration += 1; // 收到 Offer，撤销等待看门狗
        [self resetPeerConnection];
        RTC_OBJC_TYPE(RTCConfiguration) *config = [RTC_OBJC_TYPE(RTCConfiguration) new];
        config.iceServers = @[]; // LAN-only: no public STUN/TURN service is used.
        RTC_OBJC_TYPE(RTCMediaConstraints) *constraints = [[RTC_OBJC_TYPE(RTCMediaConstraints) alloc] initWithMandatoryConstraints:nil optionalConstraints:nil];
        self.pendingCandidates = [NSMutableArray array];
        self.peer = [gFactory peerConnectionWithConfiguration:config constraints:constraints delegate:self];
        gPeer = self.peer;
        RTC_OBJC_TYPE(RTCSessionDescription) *remote = [[RTC_OBJC_TYPE(RTCSessionDescription) alloc] initWithType:RTCSdpTypeOffer sdp:sdp];
        __weak TJRealtimeBridge *weakSelf = self;
        [self.peer setRemoteDescription:remote completionHandler:^(NSError *error) {
            __strong TJRealtimeBridge *strongSelf = weakSelf;
            if (!strongSelf) return;
            if (error) { TJStatus([NSString stringWithFormat:@"设置远端 Offer 失败：%@", error.localizedDescription]); return; }
            for (RTCIceCandidate *queued in strongSelf.pendingCandidates) [strongSelf.peer addIceCandidate:queued];
            [strongSelf.pendingCandidates removeAllObjects];
            [strongSelf.peer answerForConstraints:constraints completionHandler:^(RTC_OBJC_TYPE(RTCSessionDescription) *answer, NSError *answerError) {
                if (answerError || !answer) { TJStatus([NSString stringWithFormat:@"创建 Answer 失败：%@", answerError.localizedDescription ?: @"unknown"]); return; }
                [strongSelf.peer setLocalDescription:answer completionHandler:^(NSError *localError) {
                    if (localError) { TJStatus([NSString stringWithFormat:@"设置本地 SDP 失败：%@", localError.localizedDescription]); return; }
                    [strongSelf sendJSON:@{@"type": @"answer", @"sdp": strongSelf.peer.localDescription.sdp}];
                }];
            }];
        }];
        return;
    }
    if ([type isEqualToString:@"candidate"]) {
        NSDictionary *candidate = message[@"candidate"];
        if (![candidate isKindOfClass:NSDictionary.class]) return;
        RTC_OBJC_TYPE(RTCIceCandidate) *ice = [[RTC_OBJC_TYPE(RTCIceCandidate) alloc] initWithSdp:candidate[@"candidate"] ?: @"" sdpMLineIndex:[candidate[@"sdpMLineIndex"] intValue] sdpMid:candidate[@"sdpMid"]];
        if (self.peer.remoteDescription) [self.peer addIceCandidate:ice];
        else [self.pendingCandidates addObject:ice];
    } else if ([type isEqualToString:@"peer-left"]) {
        [self resetPeerConnection];
        TJStatus(@"电脑端已断开，等待重新配对。");
    }
}

- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didGenerateIceCandidate:(RTC_OBJC_TYPE(RTCIceCandidate) *)candidate {
    [self sendJSON:@{@"type": @"candidate", @"candidate": @{ @"candidate": candidate.sdp ?: @"", @"sdpMid": candidate.sdpMid ?: @"0", @"sdpMLineIndex": @(candidate.sdpMLineIndex) }}];
}

- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didChangeIceConnectionState:(RTCIceConnectionState)newState {
    if (peerConnection != self.peer) return;
    gConnected = (newState == RTCIceConnectionStateConnected || newState == RTCIceConnectionStateCompleted);
    if (!gConnected) TJPCMQueueReset();
    TJStatus([NSString stringWithFormat:@"ICE 状态：%ld", (long)newState]);
    if (newState == RTCIceConnectionStateFailed) {
        NSError *error = [NSError errorWithDomain:@"TJRealtimeBridge" code:(NSInteger)newState userInfo:@{NSLocalizedDescriptionKey: @"ICE 连接失败"}];
        [self handleTransportFailure:error];
    } else if (newState == RTCIceConnectionStateDisconnected) {
        // ICE 断开（如电脑休眠 / Wi-Fi 切换）：5 秒仍未恢复则整体重连，不再干等 Failed。
        __weak TJRealtimeBridge *weakSelf = self;
        uint64_t generation = ++self.offerWatchdogGeneration;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            __strong TJRealtimeBridge *strongSelf = weakSelf;
            if (!strongSelf || !gEnabled || generation != strongSelf.offerWatchdogGeneration) return;
            if (strongSelf.peer == peerConnection && !gConnected) {
                NSError *error = [NSError errorWithDomain:@"TJRealtimeBridge" code:(NSInteger)newState userInfo:@{NSLocalizedDescriptionKey: @"ICE 断开超时"}];
                [strongSelf handleTransportFailure:error];
            }
        });
    }
}

- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didAddStream:(RTC_OBJC_TYPE(RTCMediaStream) *)stream {
    RTC_OBJC_TYPE(RTCVideoTrack) *track = stream.videoTracks.firstObject;
    if (track) { self.remoteVideoTrack = track; [track addRenderer:self]; }
}

- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didStartReceivingOnTransceiver:(RTC_OBJC_TYPE(RTCRtpTransceiver) *)transceiver {
    RTC_OBJC_TYPE(RTCMediaStreamTrack) *track = transceiver.receiver.track;
    if ([track isKindOfClass:RTC_OBJC_TYPE(RTCVideoTrack).class]) {
        self.remoteVideoTrack = (RTC_OBJC_TYPE(RTCVideoTrack) *)track;
        [self.remoteVideoTrack addRenderer:self];
    }
}

- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didOpenDataChannel:(RTC_OBJC_TYPE(RTCDataChannel) *)dataChannel {
    if ([dataChannel.label isEqualToString:@"tj-audio-pcm"]) {
        self.audioChannel = dataChannel;
        self.audioChannel.delegate = self;
        TJStatus(@"WebRTC 音频数据通道已建立。");
    }
}

- (void)dataChannel:(RTC_OBJC_TYPE(RTCDataChannel) *)dataChannel didReceiveMessageWithBuffer:(RTC_OBJC_TYPE(RTCDataBuffer) *)buffer {
    if (![dataChannel.label isEqualToString:@"tj-audio-pcm"] || !buffer.isBinary) return;
    NSData *data = buffer.data;
    const uint8_t *bytes = (const uint8_t *)data.bytes;
    if (data.length < 24 || memcmp(bytes, "TJPC", 4) != 0 || bytes[4] != 1 || bytes[5] != 2) return;
    uint16_t header = 0; uint32_t sampleRate = 0, frames = 0;
    memcpy(&header, bytes + 6, 2); memcpy(&sampleRate, bytes + 8, 4); memcpy(&frames, bytes + 16, 4);
    if (header != 24 || frames == 0 || frames > 2048 || sampleRate < 8000 || sampleRate > 96000 || data.length != 24 + (NSUInteger)frames * 2 * sizeof(float)) return;
    BOOL accepted = TJPCMQueuePushFloat32Stereo((const float *)(bytes + 24), frames, sampleRate);
    if (accepted) { gAudioPackets += 1; gAudioBytes += data.length; }
}

// 协议可选方法的显式空实现：RTCPeerConnectionDelegate / RTCDataChannelDelegate 未用到的事件统一吞掉，
// 消除 -Wprotocol「协议方法未实现」警告，避免 Theos 的 -Werror 组合把警告升成错误。
- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didChangeSignalingState:(RTCSignalingState)stateChanged { }
- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didRemoveStream:(RTC_OBJC_TYPE(RTCMediaStream) *)stream { }
- (void)peerConnectionShouldNegotiate:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection {
    // 本桥只做单向拉流，重协商由 PC 端主导；这里保持空实现即可。
}
- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didChangeIceGatheringState:(RTCIceGatheringState)newState { }
- (void)peerConnection:(RTC_OBJC_TYPE(RTCPeerConnection) *)peerConnection didRemoveIceCandidates:(NSArray<RTC_OBJC_TYPE(RTCIceCandidate) *> *)candidates { }
- (void)dataChannelDidChangeState:(RTC_OBJC_TYPE(RTCDataChannel) *)dataChannel { }

- (void)setSize:(CGSize)size { }
- (void)renderFrame:(RTC_OBJC_TYPE(RTCVideoFrame) *)frame {
    id<RTC_OBJC_TYPE(RTCVideoFrameBuffer)> buffer = frame.buffer;
    if (![buffer isKindOfClass:RTC_OBJC_TYPE(RTCCVPixelBuffer).class]) return;
    CVPixelBufferRef pixel = ((RTC_OBJC_TYPE(RTCCVPixelBuffer) *)buffer).pixelBuffer;
    if (!pixel) return;
    CVPixelBufferRetain(pixel);
    os_unfair_lock_lock(&gFrameLock);
    CVPixelBufferRef old = gLatestPixelBuffer;
    gLatestPixelBuffer = pixel;
    gLatestFrameTime = CACurrentMediaTime();
    gVideoFrames += 1;
    os_unfair_lock_unlock(&gFrameLock);
    if (old) CVPixelBufferRelease(old);
}

@end

%ctor {
    @autoreleasepool {
        gStateQueue = dispatch_queue_create("cn.tujiang.realtimebridge.state", DISPATCH_QUEUE_SERIAL);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            TJInstallHooks();
        });
    }
}
