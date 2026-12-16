#import <Preferences/PSListController.h>
#import <Preferences/PSSpecifier.h>

@interface TJRealtimeBridgeRootListController : PSListController
@end

@implementation TJRealtimeBridgeRootListController
- (NSArray *)specifiers {
    if (!_specifiers) {
        _specifiers = [self loadSpecifiersFromPlistName:@"Root" target:self];
    }
    return _specifiers;
}
@end
