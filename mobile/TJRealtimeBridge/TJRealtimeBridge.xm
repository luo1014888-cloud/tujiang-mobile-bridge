#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import <QuartzCore/QuartzCore.h>
#import <os/lock.h>
#import <string.h>
#include <atomic>
#include <math.h>
#import <substrate.h>
#import <WebRTC/WebRTC.h>
#import <WebRTC/RTCSSLAdapter.h>
#import <WebRTC/RTCCVPixelBuffer.h>
#import "TJPCMQueue.h"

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
+ (instancetype)shared;
- (void)start;
- (void)stop;
- (void)scheduleReconnect;
- (void)handleTransportFailure:(NSError *)error;
- (void)resetPeerConnection;
@end

@implementation TJRealtimeBridge
+ (instancetype)shared { static TJRealtimeBridge *v; static dispatch_once_t once; dispatch_once(&once, ^{ v = [TJRealtimeBridge new]; }); return v; }

- (void)start {
    if (self.socket || self.peer) return;
    NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:kTJPrefsSuite];
    self.host = [prefs stringForKey:@"host"] ?: @"";
    self.room = [prefs stringForKey:@"room"] ?: @"";
    self.token = [prefs stringForKey:@"token"] ?: @"";
    self.port = [prefs integerForKey:@"port"] ?: 8766;
    gAudioGain = (float)MAX(0.0, MIN(2.0, [prefs objectForKey:@"audioGain"] ? [prefs floatForKey:@"audioGain"] : 1.0));
    if (![prefs boolForKey:@"enabled"] || !self.host.length || !self.room.length || !self.token.length) {
        TJStatus(@"WebRTC 未启用或配对参数不完整；原有 HLS 模式不受影响。");
        return;
    }
    gEnabled = YES;
    TJPCMQueueReset();
    if (!gFactory) {
        RTCInitializeSSL();
        gFactory = [[RTC_OBJC_TYPE(RTCPeerConnectionFactory) alloc] init];
    }
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"ws://%@:%ld/signal", self.host, (long)self.port]];
    if (!url) { gEnabled = NO; TJStatus(@"WebRTC 信令地址无效。"); return; }
    gSession = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.ephemeralSessionConfiguration];
    self.socket = [gSession webSocketTaskWithURL:url];
    gSocket = self.socket;
    [self.socket resume];
    [self receiveNextMessage];
    [self sendJSON:@{@"type": @"join", @"role": @"phone", @"room": self.room, @"token": self.token}];
    TJStatus(@"正在连接电脑端 WebRTC 信令服务…");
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
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        __strong typeof(weakSelf) self = weakSelf;
        if (!self || !gEnabled || generation != gReconnectGeneration) return;
        NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:kTJPrefsSuite];
        if (![prefs boolForKey:@"enabled"]) { [self stop]; return; }
        [self start];
    });
}

- (void)handleTransportFailure:(NSError *)error {
    if (!gEnabled) return;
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
    __weak typeof(self) weakSelf = self;
    [socket sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:text] completionHandler:^(NSError *error) {
        __strong typeof(weakSelf) self = weakSelf;
        if (error && self.socket == socket) [self handleTransportFailure:error];
    }];
}

- (void)receiveNextMessage {
    NSURLSessionWebSocketTask *socket = self.socket;
    if (!socket) return;
    __weak typeof(self) weakSelf = self;
    [socket receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self || self.socket != socket) return;
        if (error) { [self handleTransportFailure:error]; return; }
        if (message.type == NSURLSessionWebSocketMessageTypeString) {
            NSData *data = [message.string dataUsingEncoding:NSUTF8StringEncoding];
            NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if ([json isKindOfClass:NSDictionary.class]) [self handleSignal:json];
        }
        if (self.socket == socket) [self receiveNextMessage];
    }];
}

- (void)handleSignal:(NSDictionary *)message {
    NSString *type = message[@"type"];
    if ([type isEqualToString:@"peer-ready"]) { TJStatus(@"电脑端已就绪，等待 WebRTC Offer。"); return; }
    if ([type isEqualToString:@"offer"]) {
        NSString *sdp = message[@"sdp"];
        if (![sdp isKindOfClass:NSString.class] || sdp.length > 60000) return;
        [self resetPeerConnection];
        RTC_OBJC_TYPE(RTCConfiguration) *config = [RTC_OBJC_TYPE(RTCConfiguration) new];
        config.iceServers = @[]; // LAN-only: no public STUN/TURN service is used.
        RTC_OBJC_TYPE(RTCMediaConstraints) *constraints = [[RTC_OBJC_TYPE(RTCMediaConstraints) alloc] initWithMandatoryConstraints:nil optionalConstraints:nil];
        self.pendingCandidates = [NSMutableArray array];
        self.peer = [gFactory peerConnectionWithConfiguration:config constraints:constraints delegate:self];
        gPeer = self.peer;
        RTC_OBJC_TYPE(RTCSessionDescription) *remote = [[RTC_OBJC_TYPE(RTCSessionDescription) alloc] initWithType:RTCSdpTypeOffer sdp:sdp];
        __weak typeof(self) weakSelf = self;
        [self.peer setRemoteDescription:remote completionHandler:^(NSError *error) {
            __strong typeof(weakSelf) self = weakSelf;
            if (!self) return;
            if (error) { TJStatus([NSString stringWithFormat:@"设置远端 Offer 失败：%@", error.localizedDescription]); return; }
            for (RTCIceCandidate *queued in self.pendingCandidates) [self.peer addIceCandidate:queued];
            [self.pendingCandidates removeAllObjects];
            [self.peer answerForConstraints:constraints completionHandler:^(RTC_OBJC_TYPE(RTCSessionDescription) *answer, NSError *answerError) {
                if (answerError || !answer) { TJStatus([NSString stringWithFormat:@"创建 Answer 失败：%@", answerError.localizedDescription ?: @"unknown"]); return; }
                [self.peer setLocalDescription:answer completionHandler:^(NSError *localError) {
                    if (localError) { TJStatus([NSString stringWithFormat:@"设置本地 SDP 失败：%@", localError.localizedDescription]); return; }
                    [self sendJSON:@{@"type": @"answer", @"sdp": self.peer.localDescription.sdp}];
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
