ARCHS = arm64
TARGET = iphone:clang:latest:14.0
INSTALL_TARGET_PROCESSES = TikTok

include $(THEOS)/makefiles/common.mk

TWEAK_NAME = TJRealtimeBridge
TJRealtimeBridge_FILES = TJRealtimeBridge.xm TJPCMQueue.mm
TJRealtimeBridge_FRAMEWORKS = Foundation AVFoundation CoreMedia CoreVideo VideoToolbox AudioToolbox
TJRealtimeBridge_PRIVATE_FRAMEWORKS =
TJRealtimeBridge_CFLAGS = -fobjc-arc -Wno-deprecated-declarations -Wno-error=arc-retain-cycles -Wno-error=protocol -F$(THEOS_PROJECT_DIR)/vendor
TJRealtimeBridge_CCFLAGS = -std=c++17 -fobjc-arc
TJRealtimeBridge_LDFLAGS = -F$(THEOS_PROJECT_DIR)/vendor -Wl,-rpath,@loader_path/../../Frameworks -weak_framework WebRTC
TJRealtimeBridge_LIBRARIES = substrate

include $(THEOS_MAKE_PATH)/tweak.mk
