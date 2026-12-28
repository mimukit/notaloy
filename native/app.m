// NSApplication, the hotkey, the menu bar item, and the restart that gives memory back.
#import "quicknote.h"
#import <Carbon/Carbon.h>
#include <crt_externs.h>
#include <mach-o/dyld.h>
#include <spawn.h>

#define QUEUE 256
static struct { uint64_t event, at; } g_queue[QUEUE];
static size_t g_head, g_count;
static uint64_t g_event_at;
static NSStatusItem *g_item;
static EventHotKeyRef g_key;

uint64_t qn_now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }
uint64_t qn_cpu(void) { return clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID); }
uint64_t qn_pid(void) { return (uint64_t)getpid(); }
uint64_t qn_event_at(void) { return g_event_at; }

void qn_push(uint64_t event, uint64_t at) {
    // Many edits in one turn are one edit. The latest time counts.
    if (g_count > 0 && event == QN_EDITED) {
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

uint64_t qn_wait(uint64_t deadline) {
    while (g_count == 0) {
        @autoreleasepool {
            uint64_t now = qn_now();
            if (deadline && now >= deadline) { g_event_at = now; return QN_TIMEOUT; }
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

@interface QNApp : NSObject <NSApplicationDelegate, NSMenuDelegate>
@end
@implementation QNApp
- (void)toggle:(id)sender { qn_push(QN_TOGGLE, qn_now()); }
- (void)quit:(id)sender { qn_push(QN_QUIT, qn_now()); }
// Logging out or `osascript -e 'quit app'`: Blood saves first, then the process ends.
- (void)quitEvent:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply { qn_push(QN_QUIT, qn_now()); }
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)any { qn_push(QN_SHOW, qn_now()); return NO; }
- (void)menuNeedsUpdate:(NSMenu *)menu { [menu itemAtIndex:0].title = qn_showing() ? @"Hide" : @"Show"; }
@end
static QNApp *g_app;

// Drawn by hand, so that a rested process loads no fonts and no symbol catalogue.
static NSImage *icon(void) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(16, 16) flipped:NO drawingHandler:^BOOL(NSRect r) {
        [NSColor.blackColor set];
        NSBezierPath *page = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(2.5, 1.5, 11, 13) xRadius:2 yRadius:2];
        page.lineWidth = 1.3;
        [page stroke];
        for (int i = 0; i < 3; i++) NSRectFill(NSMakeRect(5, 4.5 + 3 * i, i ? 6 : 4, 1.2));
        return YES;
    }];
    image.template = YES;
    return image;
}

static OSStatus pressed(EventHandlerCallRef next, EventRef event, void *context) {
    qn_push(QN_TOGGLE, qn_now());
    return noErr;
}

void qn_start(void) {
    @autoreleasepool {
        // Started by `qn_renew`: wait until the process before this one is gone, with its hotkey and its icon.
        const char *fd = getenv("QN_WAIT_FD");
        if (fd) {
            char byte;
            while (read(atoi(fd), &byte, 1) < 0 && errno == EINTR) {}
            close(atoi(fd));
            unsetenv("QN_WAIT_FD");
        }
        [NSApplication sharedApplication];
        NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
        g_app = [QNApp new];
        NSApp.delegate = g_app;
        [NSApp finishLaunching];
        [NSAppleEventManager.sharedAppleEventManager setEventHandler:g_app andSelector:@selector(quitEvent:reply:)
            forEventClass:kCoreEventClass andEventID:kAEQuitApplication];
        EventTypeSpec kind = {kEventClassKeyboard, kEventHotKeyPressed};
        InstallApplicationEventHandler(pressed, 1, &kind, NULL, NULL);
        g_item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
        g_item.button.image = icon();
        NSMenu *menu = [NSMenu new];
        [menu addItemWithTitle:@"Show" action:@selector(toggle:) keyEquivalent:@""].target = g_app;
        [menu addItemWithTitle:@"Quit" action:@selector(quit:) keyEquivalent:@""].target = g_app;
        menu.delegate = g_app;
        g_item.menu = menu;
    }
}

// Ctrl+Option and this key. Exclusive, so that a key another app owns is refused instead of shared.
bool qn_hotkey(uint64_t code) {
    if (g_key) { UnregisterEventHotKey(g_key); g_key = NULL; }
    EventHotKeyID name = {'QNot', 1};
    return RegisterEventHotKey((UInt32)code, controlKey | optionKey, name, GetApplicationEventTarget(), kEventHotKeyExclusive, &g_key) == noErr;
}

// For the test control: whether macOS shows the menu bar item, and where.
NSString *qn_item(void) {
    NSWindow *w = g_item.button.window;
    return [NSString stringWithFormat:@"shown=%d frame=%@", (w.occlusionState & NSWindowOcclusionStateVisible) != 0, NSStringFromRect(w.frame)];
}

static uint64_t fill(NSString *text, uint8_t *out, size_t cap) {
    size_t n = [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (n && n <= cap) [text getBytes:out maxLength:cap usedLength:NULL encoding:NSUTF8StringEncoding options:0 range:NSMakeRange(0, text.length) remainingRange:NULL];
    return n;
}

uint64_t qn_bundle_parent(uint8_t *out, size_t cap) {
    @autoreleasepool { return fill(NSBundle.mainBundle.bundlePath.stringByDeletingLastPathComponent, out, cap); }
}

uint64_t qn_text(uint8_t *out, size_t cap) {
    @autoreleasepool { return fill(qn_editor.string ?: @"", out, cap); }
}

// Starts this binary again and ends this process. Comes back only when that failed.
// A new process rather than `execv`: Bloodcast found that macOS refuses a menu bar item after `execv`.
// The idea is from its rest mode; the code is not.
void qn_renew(const uint8_t *args, size_t len) {
    @autoreleasepool {
        char path[4096];
        uint32_t size = sizeof path;
        if (_NSGetExecutablePath(path, &size) != 0) return;
        NSArray<NSString *> *list = [[[NSString alloc] initWithBytes:args length:len encoding:NSUTF8StringEncoding] componentsSeparatedByString:@"\n"];
        char *argv[list.count + 2];
        argv[0] = path;
        for (NSUInteger i = 0; i < list.count; i++) argv[i + 1] = (char *)list[i].UTF8String;
        argv[list.count + 1] = NULL;
        if (g_key) { UnregisterEventHotKey(g_key); g_key = NULL; }
        int ends[2];
        if (pipe(ends) != 0) return;
        fcntl(ends[1], F_SETFD, FD_CLOEXEC);
        char fd[16];
        snprintf(fd, sizeof fd, "%d", ends[0]);
        setenv("QN_WAIT_FD", fd, 1);
        pid_t pid;
        int bad = posix_spawn(&pid, path, NULL, NULL, argv, *_NSGetEnviron());
        unsetenv("QN_WAIT_FD");
        if (bad) { close(ends[0]); close(ends[1]); return; }
        // Closes the pipe, which lets the new process go on.
        _exit(0);
    }
}
