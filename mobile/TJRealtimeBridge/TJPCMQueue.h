#import <Foundation/Foundation.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void TJPCMQueueReset(void);
BOOL TJPCMQueuePushFloat32Stereo(const float *samples, uint32_t frames, uint32_t sampleRate);
uint32_t TJPCMQueueMixInto(float *destination, uint32_t frames, uint32_t channels, float gain);
uint64_t TJPCMQueueDroppedFrames(void);
uint64_t TJPCMQueueReadFrames(void);

#ifdef __cplusplus
}
#endif
