#import <AccessorySetupKit/AccessorySetupKit.h>
#import <UIKit/UIKit.h>
#import <dlfcn.h>

// Older systems can still run the app and use CoreBluetooth and LAN discovery.
bool smartlink_has_hotspot_picker(void) {
    if (@available(iOS 18, *)) {
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            dlopen("/System/Library/Frameworks/AccessorySetupKit.framework/AccessorySetupKit", RTLD_LAZY | RTLD_LOCAL);
        });
        return NSClassFromString(@"ASAccessorySession") != Nil &&
            [[[NSBundle mainBundle] objectForInfoDictionaryKey:@"NSAccessorySetupKitSupports"] containsObject:@"WiFi"];
    }
    return false;
}

// Invoked on a Rust blocking worker. UIKit and all mutable picker state stay on the main queue.
int smartlink_pick_hotspot(char *output, size_t capacity) {
    if (!smartlink_has_hotspot_picker() || NSThread.isMainThread) return -1;
    if (@available(iOS 18, *)) {
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block ASAccessorySession *session;
        __block NSString *selected;
        __block BOOL failed = NO;
        dispatch_async(dispatch_get_main_queue(), ^{
            session = [[NSClassFromString(@"ASAccessorySession") alloc] init];
            [session activateWithQueue:dispatch_get_main_queue() eventHandler:^(ASAccessoryEvent *event) {
                switch (event.eventType) {
                    case ASAccessoryEventTypeActivated: {
                        ASDiscoveryDescriptor *descriptor = [[NSClassFromString(@"ASDiscoveryDescriptor") alloc] init];
                        descriptor.SSIDPrefix = @"TS-";
                        ASPickerDisplayItem *item = [[NSClassFromString(@"ASPickerDisplayItem") alloc]
                            initWithName:@"TSYD SmartLink" productImage:[UIImage systemImageNamed:@"wifi.router"] ?: [UIImage systemImageNamed:@"wifi"] descriptor:descriptor];
                        [session showPickerForDisplayItems:@[item] completionHandler:^(NSError *error) {
                            if (error) { failed = YES; dispatch_semaphore_signal(done); }
                        }];
                        break;
                    }
                    case ASAccessoryEventTypeAccessoryAdded:
                    case ASAccessoryEventTypeAccessoryChanged:
                        selected = [event.accessory.SSID copy];
                        break;
                    case ASAccessoryEventTypeInvalidated:
                    case ASAccessoryEventTypePickerSetupFailed:
                        failed = YES;
                        dispatch_semaphore_signal(done);
                        break;
                    case ASAccessoryEventTypePickerDidDismiss:
                        dispatch_semaphore_signal(done);
                        break;
                    default: break;
                }
            }];
        });
        long timedOut = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90LL * NSEC_PER_SEC));
        __block int result = -1;
        dispatch_sync(dispatch_get_main_queue(), ^{
            if (!timedOut && !failed) {
                result = selected == nil ? 0 : ([selected getCString:output maxLength:capacity encoding:NSUTF8StringEncoding] ? 1 : -1);
            }
            [session invalidate];
            session = nil;
        });
        return result;
    }
    return -1;
}
