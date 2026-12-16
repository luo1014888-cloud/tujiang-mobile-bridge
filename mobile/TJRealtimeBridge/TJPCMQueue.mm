#import "TJPCMQueue.h"
#include <atomic>
#include <algorithm>
#include <cmath>
#include <cstring>

namespace {
constexpr uint64_t kCapacityFrames = 16384; // ~341 ms at 48 kHz; cap latency under prolonged audio backpressure.
constexpr uint64_t kMask = kCapacityFrames - 1;
static_assert((kCapacityFrames & (kCapacityFrames - 1)) == 0, "capacity must be a power of two");
static float gRing[kCapacityFrames * 2];
static std::atomic<uint64_t> gWrite{0};
static std::atomic<uint64_t> gRead{0};
static std::atomic<uint64_t> gDropped{0};
static std::atomic<uint64_t> gReadFrames{0};
}

extern "C" void TJPCMQueueReset(void) {
    gRead.store(gWrite.load(std::memory_order_acquire), std::memory_order_release);
    gDropped.store(0, std::memory_order_relaxed);
    gReadFrames.store(0, std::memory_order_relaxed);
}

extern "C" BOOL TJPCMQueuePushFloat32Stereo(const float *samples, uint32_t frames, uint32_t sampleRate) {
    if (!samples || frames == 0 || sampleRate < 8000 || sampleRate > 96000) return NO;
    const uint64_t write = gWrite.load(std::memory_order_relaxed);
    const uint64_t read = gRead.load(std::memory_order_acquire);
    const uint64_t freeFrames = kCapacityFrames - (write - read);
    if (freeFrames < 2) {
        gDropped.fetch_add(frames, std::memory_order_relaxed);
        return NO;
    }

    // Linear resampling to the 48 kHz format expected by the existing AudioUnit path.
    const double ratio = static_cast<double>(sampleRate) / 48000.0;
    const uint32_t outputFrames = sampleRate == 48000 ? frames : static_cast<uint32_t>(std::ceil(frames / ratio));
    const uint32_t accepted = static_cast<uint32_t>(std::min<uint64_t>(outputFrames, freeFrames));
    for (uint32_t i = 0; i < accepted; ++i) {
        const double sourcePosition = sampleRate == 48000 ? i : i * ratio;
        const uint32_t a = std::min<uint32_t>(static_cast<uint32_t>(sourcePosition), frames - 1);
        const uint32_t b = std::min<uint32_t>(a + 1, frames - 1);
        const float t = static_cast<float>(sourcePosition - a);
        const float left = samples[a * 2] + (samples[b * 2] - samples[a * 2]) * t;
        const float right = samples[a * 2 + 1] + (samples[b * 2 + 1] - samples[a * 2 + 1]) * t;
        const uint64_t slot = (write + i) & kMask;
        gRing[slot * 2] = std::isfinite(left) ? std::max(-1.0f, std::min(1.0f, left)) : 0.0f;
        gRing[slot * 2 + 1] = std::isfinite(right) ? std::max(-1.0f, std::min(1.0f, right)) : 0.0f;
    }
    if (accepted < outputFrames) gDropped.fetch_add(outputFrames - accepted, std::memory_order_relaxed);
    gWrite.store(write + accepted, std::memory_order_release);
    return accepted > 0;
}

extern "C" uint32_t TJPCMQueueMixInto(float *destination, uint32_t frames, uint32_t channels, float gain) {
    if (!destination || frames == 0 || channels != 2) return 0;
    const uint64_t read = gRead.load(std::memory_order_relaxed);
    const uint64_t write = gWrite.load(std::memory_order_acquire);
    const uint32_t available = static_cast<uint32_t>(std::min<uint64_t>(frames, write - read));
    const float safeGain = std::isfinite(gain) ? std::max(0.0f, std::min(2.0f, gain)) : 1.0f;
    for (uint32_t i = 0; i < available; ++i) {
        const uint64_t slot = (read + i) & kMask;
        const float l = destination[i * 2] + gRing[slot * 2] * safeGain;
        const float r = destination[i * 2 + 1] + gRing[slot * 2 + 1] * safeGain;
        destination[i * 2] = std::max(-1.0f, std::min(1.0f, l));
        destination[i * 2 + 1] = std::max(-1.0f, std::min(1.0f, r));
    }
    gRead.store(read + available, std::memory_order_release);
    gReadFrames.fetch_add(available, std::memory_order_relaxed);
    return available;
}

extern "C" uint64_t TJPCMQueueDroppedFrames(void) { return gDropped.load(std::memory_order_relaxed); }
extern "C" uint64_t TJPCMQueueReadFrames(void) { return gReadFrames.load(std::memory_order_relaxed); }
