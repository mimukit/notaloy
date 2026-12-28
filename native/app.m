// NSApplication, the event queue that Blood reads, and the global hotkey.
#import "bridge.h"
#import <Carbon/Carbon.h>

#define QUEUE 256
static struct { uint64_t event, at; } g_queue[QUEUE];
static size_t g_head, g_count;
static uint64_t g_event_at;
static EventHotKeyRef g_key;

uint64_t nt_now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }
uint64_t nt_event_at(void) { return g_event_at; }

void nt_push(uint64_t event, uint64_t at) {
    // Many edits in one turn are one edit. The latest time counts.
    if (g_count > 0 && event == NT_EDITED) {
        size_t last = (g_head + g_count - 1) % QUEUE;
        if (g_queue[last].event == event) { g_queue[last].at = at; return; }
    }
    if (g_count == QUEUE) return;
    size_t slot = (g_head + g_count++) % QUEUE;
    g_queue[slot].event = event;
    g_queue[slot].at = at;
    // Makes nextEventMatchingMask return.
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0
        timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}

// Blocks in the AppKit event loop until there is an event for Blood, or until `deadline` (0 for none).
uint64_t nt_wait(uint64_t deadline) {
    while (g_count == 0) {
        @autoreleasepool {
            uint64_t now = nt_now();
            if (deadline && now >= deadline) { g_event_at = now; return NT_DEADLINE; }
            NSDate *until = deadline ? [NSDate dateWithTimeIntervalSinceNow:(double)(deadline - now) / 1e9] : NSDate.distantFuture;
            NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:until inMode:NSDefaultRunLoopMode dequeue:YES];
            if (e) { [NSApp sendEvent:e]; [NSApp updateWindows]; }
        }
    }
    uint64_t event = g_queue[g_head].event;
    g_event_at = g_queue[g_head].at;
    g_head = (g_head + 1) % QUEUE;
    g_count--;
    return event;
}

@interface NTApp : NSObject <NSApplicationDelegate>
@end
@implementation NTApp
// Logging out, or another app that asks this one to quit: Blood saves first, then the process ends.
- (void)quitEvent:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply { nt_push(NT_QUIT, nt_now()); }
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)any { nt_push(NT_SHOW, nt_now()); return NO; }
@end

static OSStatus pressed(EventHandlerCallRef next, EventRef event, void *context) {
    nt_push(NT_TOGGLE, nt_now());
    return noErr;
}

// EDIT_MENU of src/keys.blood.
static NSString *g_menu;

// The Edit menu carries its key equivalents to the text view. Made with the window and not at the start, because it
// takes more than 1 MB, which a resting app must not keep.
void nt_make_menu(void) {
    NSMenu *bar = [NSMenu new], *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    for (NSString *line in [g_menu componentsSeparatedByString:@"\n"]) {
        NSArray<NSString *> *parts = [line componentsSeparatedByString:@"\t"];
        [edit addItemWithTitle:parts[0] action:NSSelectorFromString(parts[1]) keyEquivalent:parts[2]];
    }
    [bar addItem:[NSMenuItem new]];
    [bar addItem:[NSMenuItem new]];
    bar.itemArray[1].submenu = edit;
    NSApp.mainMenu = bar;
}

void nt_start(const uint8_t *menu, size_t len) {
    @autoreleasepool {
        nt_wait_for_parent();
        [NSApplication sharedApplication];
        NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
        static NTApp *delegate;
        delegate = [NTApp new];
        NSApp.delegate = delegate;
        g_menu = [[NSString alloc] initWithBytes:menu length:len encoding:NSUTF8StringEncoding];
        [NSApp finishLaunching];
        [NSAppleEventManager.sharedAppleEventManager setEventHandler:delegate andSelector:@selector(quitEvent:reply:)
            forEventClass:kCoreEventClass andEventID:kAEQuitApplication];
        EventTypeSpec kind = {kEventClassKeyboard, kEventHotKeyPressed};
        InstallApplicationEventHandler(pressed, 1, &kind, NULL, NULL);
        nt_make_status();
#ifdef NOTALOY_TEST
        nt_test_start();
#endif
    }
}

#ifndef NOTALOY_TEST
bool nt_tracing(void) { return false; }
void nt_trace(const uint8_t *text, size_t len) {}
#endif

void nt_release_hotkey(void) {
    if (g_key) UnregisterEventHotKey(g_key);
    g_key = NULL;
}

// Ctrl+Option and this key. Exclusive, so that a key another app owns is refused instead of shared.
bool nt_hotkey(uint64_t code) {
    nt_release_hotkey();
    EventHotKeyID name = {'Ntly', 1};
    return RegisterEventHotKey((UInt32)code, controlKey | optionKey, name, GetApplicationEventTarget(), kEventHotKeyExclusive, &g_key) == noErr;
}
