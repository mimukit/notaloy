// The panel and everything in it except the text: the title, the two icons, the footer and the fades.
#import "bridge.h"
#import <QuartzCore/QuartzCore.h>

NSPanel *nt_panel;
static NSScrollView *g_scroll;
static NSTextField *g_title, *g_count;
static NSString *g_notice = @"";
static bool g_inside; // the pointer is over the window

bool nt_showing(void) { return nt_panel.visible; }

// ---- Fades

static void fade(NSView *view, CGFloat alpha) {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) { view.alphaValue = alpha; return; }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *c) { c.duration = nt_fade; view.animator.alphaValue = alpha; }];
}

// The word count shows while the pointer is over the window, and a notice always.
static void show_footer(bool slowly) {
    bool notice = g_notice.length > 0;
    g_count.textColor = nt_color(notice ? NTText : NTDim);
    if (slowly) fade(g_count, notice || g_inside); else g_count.alphaValue = notice || g_inside;
}

// A disabled icon in the title bar, dim until the pointer is on it: two images, of which the bright one fades in.
@interface NTIcon : NSButton
@property NSImageView *bright;
@end
@implementation NTIcon
- (instancetype)initWithSymbol:(NSString *)symbol label:(NSString *)label {
    self = [super initWithFrame:NSMakeRect(0, 0, 28, 28)];
    NSImage *image = [[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:label]
        imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:14 weight:NSFontWeightMedium]];
    self.bordered = NO;
    self.imagePosition = NSImageOnly;
    self.image = image;
    ((NSButtonCell *)self.cell).imageDimsWhenDisabled = NO;
    self.contentTintColor = nt_color(NTDim);
    self.enabled = NO;
    self.toolTip = [label stringByAppendingString:@" (not available yet)"];
    self.accessibilityLabel = label;
    self.bright = [[NSImageView alloc] initWithFrame:self.bounds];
    self.bright.image = image;
    self.bright.contentTintColor = nt_color(NTText);
    self.bright.alphaValue = 0;
    self.bright.accessibilityElement = NO;
    [self addSubview:self.bright];
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect owner:self userInfo:nil]];
    return self;
}
- (void)mouseEntered:(NSEvent *)e { fade(self.bright, 1); }
- (void)mouseExited:(NSEvent *)e { fade(self.bright, 0); }
@end

// The one flat surface. Knows whether the pointer is over the window.
@interface NTSurface : NSView
@end
@implementation NTSurface
- (BOOL)isFlipped { return YES; }
- (BOOL)isOpaque { return YES; }
- (void)drawRect:(NSRect)r { [nt_color(NTBack) set]; NSRectFill(r); }
- (void)setInside:(bool)yes {
    if (yes == g_inside) return;
    g_inside = yes;
    nt_text_changed();
    show_footer(true);
}
- (void)mouseEntered:(NSEvent *)e { [self setInside:true]; }
- (void)mouseExited:(NSEvent *)e { [self setInside:false]; }
- (void)resizeSubviewsWithOldSize:(NSSize)old { [self place]; }
- (void)place {
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    g_scroll.frame = NSMakeRect(0, nt_space.header, w, h - nt_space.header - nt_space.footer);
    g_title.frame = NSMakeRect(92, round((nt_space.header - 16) / 2), w - 184, 16);
    g_count.frame = NSMakeRect(60, h - nt_space.footer + round((nt_space.footer - 16) / 2), w - 120, 16);
}
@end

// Reads the text once for both labels.
void nt_text_changed(void) {
    NSString *text = nt_editor.string;
    unichar *units = malloc((text.length + 1) * sizeof *units), title[120];
    [text getCharacters:units range:NSMakeRange(0, text.length)];
    NSString *name = [NSString stringWithCharacters:title length:nt_title(units, text.length, title, 120)];
    if (![name isEqual:g_title.stringValue]) g_title.stringValue = nt_panel.title = name;
    if (g_notice.length) {
        g_count.stringValue = g_notice;
    } else if (g_inside) {
        uint64_t n = nt_words(units, text.length);
        g_count.stringValue = n == 1 ? @"1 word" : [NSString stringWithFormat:@"%@ words", [NSNumberFormatter localizedStringFromNumber:@(n) numberStyle:NSNumberFormatterDecimalStyle]];
    }
    free(units);
}

// Shows a problem in the footer and in the menu bar until the text is empty again.
void nt_notice(const uint8_t *text, size_t len) {
    @autoreleasepool {
        g_notice = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
        nt_status_notice(g_notice);
        if (!nt_panel) return;
        nt_text_changed();
        show_footer(false);
    }
}

static NSTextField *label(NSFont *font) {
    NSTextField *l = [NSTextField labelWithString:@""];
    l.font = font;
    l.textColor = nt_color(NTDim);
    l.alignment = NSTextAlignmentCenter;
    l.lineBreakMode = NSLineBreakByTruncatingTail;
    return l;
}

@interface NTPanel : NSPanel
@end
@implementation NTPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (void)cancelOperation:(id)sender { nt_push(NT_HIDE, nt_now()); }
@end

@interface NTWindow : NSObject <NSWindowDelegate>
@end
@implementation NTWindow
- (BOOL)windowShouldClose:(NSWindow *)window { nt_push(NT_HIDE, nt_now()); return NO; }
- (void)windowDidChangeOcclusionState:(NSNotification *)note {
    if (nt_panel.occlusionState & NSWindowOcclusionStateVisible) nt_push(NT_VISIBLE, nt_now());
}
@end

void nt_make_window(NSScrollView *scroll, NSResponder *first) {
    NSRect frame = NSMakeRect(0, 0, nt_space.width, nt_space.height);
    // No NSWindowStyleMaskMiniaturizable: this app has no Dock icon, so a minimised panel would be hard to get back.
    nt_panel = [[NTPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:YES];
    nt_panel.titlebarAppearsTransparent = YES;
    nt_panel.titleVisibility = NSWindowTitleHidden;
    nt_panel.backgroundColor = nt_color(NTBack);
    nt_panel.minSize = NSMakeSize(nt_space.min_width, nt_space.min_height);
    nt_panel.level = NSFloatingWindowLevel;
    nt_panel.releasedWhenClosed = NO;
    nt_panel.hidesOnDeactivate = NO;
    nt_panel.animationBehavior = NSWindowAnimationBehaviorNone;
    nt_panel.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
    // An empty toolbar makes the title bar as high as the header, which also centres the three window buttons in it.
    nt_panel.toolbar = [[NSToolbar alloc] initWithIdentifier:@"empty"];
    nt_panel.toolbarStyle = NSWindowToolbarStyleUnifiedCompact;
    nt_panel.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;

    NSView *icons = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 68, nt_space.header)];
    CGFloat x = 0;
    for (NTIcon *icon in @[[[NTIcon alloc] initWithSymbol:@"plus" label:@"New note"], [[NTIcon alloc] initWithSymbol:@"line.3.horizontal" label:@"Note list"]]) {
        icon.frameOrigin = NSMakePoint(x, (nt_space.header - 28) / 2 + 1);
        x += 30;
        [icons addSubview:icon];
    }
    NSTitlebarAccessoryViewController *right = [NSTitlebarAccessoryViewController new];
    right.view = icons;
    right.layoutAttribute = NSLayoutAttributeTrailing;
    [nt_panel addTitlebarAccessoryViewController:right];

    NTSurface *surface = [[NTSurface alloc] initWithFrame:frame];
    g_scroll = scroll;
    g_title = label(nt_title_font());
    g_count = label(nt_count_font());
    [surface addSubview:scroll];
    [surface addSubview:g_title];
    [surface addSubview:g_count];
    [surface addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect owner:surface userInfo:nil]];
    nt_panel.contentView = surface;
    [surface place];
    nt_panel.initialFirstResponder = (NSView *)first;
    static NTWindow *delegate;
    delegate = [NTWindow new];
    nt_panel.delegate = delegate;
    show_footer(false);
}

void nt_show(void) {
    @autoreleasepool {
        [nt_panel makeKeyAndOrderFront:nil];
        [nt_panel orderFrontRegardless];
        // The pointer may be there already.
        [(NTSurface *)nt_panel.contentView setInside:NSPointInRect(NSEvent.mouseLocation, nt_panel.frame)];
        [nt_panel displayIfNeeded];
        [CATransaction flush];
    }
}

void nt_hide(void) {
    @autoreleasepool {
        // Keeps what an input method was composing.
        if (nt_editor.hasMarkedText) {
            [nt_editor unmarkText];
            [nt_editor.inputContext discardMarkedText];
        }
        [nt_panel orderOut:nil];
        g_inside = false;
        show_footer(false);
    }
}
