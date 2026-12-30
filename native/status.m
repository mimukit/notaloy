// The menu bar item with Show or Hide, and Quit.
#import "bridge.h"

static NSStatusItem *g_item;

@interface NTStatus : NSObject <NSMenuDelegate>
@end
@implementation NTStatus
- (void)toggle:(id)sender { nt_push(NT_TOGGLE, nt_now()); }
- (void)quit:(id)sender { nt_push(NT_QUIT, nt_now()); }
- (void)menuNeedsUpdate:(NSMenu *)menu { [menu itemAtIndex:0].title = nt_showing() ? @"Hide" : @"Show"; }
@end

// Drawn by hand, so that a rested process loads no fonts and no symbol catalogue.
static NSImage *icon(bool warn) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(16, 16) flipped:NO drawingHandler:^BOOL(NSRect r) {
        [NSColor.blackColor set];
        NSBezierPath *page = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(2.5, 1.5, 11, 13) xRadius:2 yRadius:2];
        page.lineWidth = 1.3;
        [page stroke];
        if (warn) {
            NSRectFill(NSMakeRect(7.2, 6.8, 1.6, 5));
            NSRectFill(NSMakeRect(7.2, 4, 1.6, 1.6));
            return YES;
        }
        for (int i = 0; i < 3; i++) NSRectFill(NSMakeRect(5, 4.5 + 3 * i, i ? 6 : 4, 1.2));
        return YES;
    }];
    image.template = YES;
    return image;
}

void nt_make_status(void) {
    static NTStatus *target;
    target = [NTStatus new];
    g_item = [NSStatusBar.systemStatusBar statusItemWithLength:NSSquareStatusItemLength];
    g_item.button.image = icon(false);
    NSMenu *menu = [NSMenu new];
    [menu addItemWithTitle:@"Show" action:@selector(toggle:) keyEquivalent:@""].target = target;
    [menu addItemWithTitle:@"Quit" action:@selector(quit:) keyEquivalent:@""].target = target;
    menu.delegate = target;
    g_item.menu = menu;
}

// The window may be hidden, so a problem shows here too: the lines of the icon become an exclamation mark.
void nt_status_notice(NSString *text) {
    g_item.button.image = icon(text.length > 0);
    g_item.button.toolTip = text.length ? text : nil;
}
