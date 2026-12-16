ARCHS = arm64
TARGET = iphone:clang:latest:14.0

include $(THEOS)/makefiles/common.mk

BUNDLE_NAME = TJRealtimeBridgePrefs
TJRealtimeBridgePrefs_INSTALL_PATH = /Library/PreferenceBundles
TJRealtimeBridgePrefs_FILES = RootListController.m
TJRealtimeBridgePrefs_FRAMEWORKS = UIKit
TJRealtimeBridgePrefs_PRIVATE_FRAMEWORKS = Preferences
TJRealtimeBridgePrefs_RESOURCE_DIRS = Resources

include $(THEOS_MAKE_PATH)/bundle.mk
