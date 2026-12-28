// The panel, its chrome and the text view. Nothing here exists until the first summon.
#import "quicknote.h"
#import <QuartzCore/QuartzCore.h>

NSPanel *qn_panel;
NSTextView *qn_editor;
uint64_t qn_restyles;
NSRange qn_restyled;
bool qn_timing;
NSMutableArray<NSNumber *> *qn_style_ns, *qn_key_ns;
static NSScrollView *g_scroll;
static NSTextStorage *g_storage; // The text view does not own it.
static QNLayout *g_layout;
static NSTextField *g_title, *g_count;
static NSRange g_changed = {NSNotFound, 0};
static bool g_tracking; // the mouse is selecting
static bool g_moving;   // a movement command runs
static bool g_inside;   // the pointer is over the window

bool qn_showing(void) { return qn_panel.visible; }

// ---- Styling

static uint64_t line_at(NSUInteger i) { return [[g_storage attribute:QNLine atIndex:i effectiveRange:NULL] unsignedLongLongValue]; }
static bool leaves_open(uint64_t line) { return (line & 255) == QN_FENCE_OPEN || (line & 255) == QN_CODE_LINE; }

// Whether these characters have this style already. Setting it again is not free: TextKit then generates the glyphs of
// the lines below many times over, which took 15 ms for each key. The font is not compared, because AppKit replaces it for Bangla.
static bool has_style(NSRange range, uint64_t line, uint64_t flags) {
    NSRange run = {range.location, 0};
    while (NSMaxRange(run) < NSMaxRange(range)) {
        NSDictionary *now = [g_storage attributesAtIndex:NSMaxRange(run) effectiveRange:&run];
        if (!now[QNLine] || [now[QNLine] unsignedLongLongValue] != line || [now[QNFlags] unsignedLongLongValue] != flags || now[NSUnderlineStyleAttributeName]) return false;
    }
    return true;
}

static uint64_t style_paragraph(NSString *text, NSRange range, bool in_code) {
    unichar stack[1024];
    uint16_t stack_flags[1024];
    bool big = range.length > 1024;
    unichar *units = big ? malloc(range.length * sizeof *units) : stack;
    uint16_t *flags = big ? malloc(range.length * sizeof *flags) : stack_flags;
    [text getCharacters:units range:range];
    uint64_t line = qn_paragraph(units, range.length, in_code, flags, range.length);
    for (NSUInteger i = 0; i < range.length;) {
        NSUInteger j = i + 1;
        while (j < range.length && flags[j] == flags[i]) j++;
        NSRange run = NSMakeRange(range.location + i, j - i);
        if (!has_style(run, line, flags[i])) [g_storage setAttributes:qn_attributes(line, flags[i]) range:run];
        i = j;
    }
    if (big) { free(units); free(flags); }
    return line;
}

// Styles the paragraphs that `range` touches. Goes on after them only while a changed code fence makes
// the paragraphs that follow wrong.
static void restyle(NSRange range) {
    NSString *text = g_storage.string;
    if (range.location > text.length) range.location = text.length;
    if (NSMaxRange(range) > text.length) range.length = text.length - range.location;
    range = [text paragraphRangeForRange:range];
    qn_restyles++;
    NSUInteger at = range.location;
    bool in_code = at > 0 && leaves_open(line_at(at - 1));
    [g_storage beginEditing];
    while (at < text.length) {
        if (at >= NSMaxRange(range)) {
            uint64_t kind = line_at(at) & 255;
            if (in_code == (kind == QN_CODE_LINE || kind == QN_FENCE_CLOSE)) break;
        }
        NSRange line = [text paragraphRangeForRange:NSMakeRange(at, 0)];
        in_code = leaves_open(style_paragraph(text, line, in_code));
        at = NSMaxRange(line);
    }
    [g_storage endEditing];
    qn_restyled = NSMakeRange(range.location, at - range.location);
}

// What the next typed or composed character looks like: its neighbour, without the parts that belong to marks.
static NSDictionary *typing(void) {
    NSString *text = g_storage.string;
    NSUInteger at = qn_editor.selectedRange.location;
    NSRange para = [text paragraphRangeForRange:NSMakeRange(MIN(at, text.length), 0)];
    if (!para.length) return qn_attributes(para.location > 0 && leaves_open(line_at(para.location - 1)) ? QN_CODE_LINE : QN_BODY, 0);
    NSUInteger from = at > para.location ? at - 1 : at;
    uint64_t flags = [[g_storage attribute:QNFlags atIndex:from effectiveRange:NULL] unsignedLongLongValue];
    return qn_attributes(line_at(from), flags & QN_MARK ? 0 : flags & (QN_BOLD | QN_ITALIC | QN_CODE | QN_DONE));
}

// Makes the layout manager ask for the glyphs of these paragraphs again. This is much faster in a long note than
// `invalidateGlyphsForCharacterRange:`, after which TextKit lays out everything below as well.
static void show_again(NSRange r) {
    r = NSIntersectionRange(r, NSMakeRange(0, g_storage.length));
    if (r.length) [g_storage edited:NSTextStorageEditedAttributes range:[g_storage.string paragraphRangeForRange:r] changeInLength:0];
}

// The paragraphs that show their marks: the cursor's, or its whole code block. A selection over several
// paragraphs changes nothing, so that the text holds still while it is selected.
static void update_active(bool edited) {
    if (g_tracking || g_moving || qn_editor.hasMarkedText) return;
    NSString *text = g_storage.string;
    NSRange selected = qn_editor.selectedRange, old = g_layout.active;
    NSRange now = [text paragraphRangeForRange:selected];
    if (selected.length && [text paragraphRangeForRange:NSMakeRange(selected.location, 0)].length < now.length) return;
    if (now.length && qn_code(line_at(now.location))) {
        while (now.location > 0 && (line_at(now.location) & 255) != QN_FENCE_OPEN && qn_code(line_at(now.location - 1)))
            now = NSUnionRange(now, [text paragraphRangeForRange:NSMakeRange(now.location - 1, 0)]);
        while (NSMaxRange(now) < text.length && (line_at(NSMaxRange(now) - 1) & 255) != QN_FENCE_CLOSE && qn_code(line_at(NSMaxRange(now))))
            now = NSUnionRange(now, [text paragraphRangeForRange:NSMakeRange(NSMaxRange(now), 0)]);
    }
    if (NSEqualRanges(now, old)) return;
    g_layout.active = now;
    // Typing only changes the length of the paragraph, and it has just been styled.
    if (edited && now.location == old.location) return;
    NSClipView *clip = g_scroll.contentView;
    NSPoint origin = clip.bounds.origin;
    show_again(old);
    show_again(now);
    // Lines may wrap differently now. Keep the scroll position, unless the cursor would be out of view.
    [g_layout ensureLayoutForBoundingRect:qn_editor.visibleRect inTextContainer:qn_editor.textContainer];
    if (!NSEqualPoints(clip.bounds.origin, origin)) {
        [clip scrollToPoint:origin];
        [g_scroll reflectScrolledClipView:clip];
    }
    qn_editor.needsDisplay = YES;
}

static void update_title(NSString *text, const unichar *units) {
    uint64_t found = qn_title(units, text.length);
    NSRange r = NSMakeRange(found >> 32, found & 0xffffffff);
    NSMutableString *name = [NSMutableString new];
    for (NSUInteger i = r.location; i < NSMaxRange(r) && name.length < 120; i++) {
        uint64_t flags = [[g_storage attribute:QNFlags atIndex:i effectiveRange:NULL] unsignedLongLongValue];
        if (!(flags & (QN_MARK | QN_LEAD | QN_GAP | QN_BULLET | QN_BOX))) [name appendFormat:@"%C", units[i]];
    }
    if (!name.length) [name setString:@"New note"];
    if ([name isEqual:g_title.stringValue]) return;
    g_title.stringValue = name;
    qn_panel.title = name;
}

static void update_labels(void) {
    NSString *text = g_storage.string;
    unichar *units = malloc((text.length + 1) * sizeof *units);
    [text getCharacters:units range:NSMakeRange(0, text.length)];
    update_title(text, units);
    if (g_inside) {
        uint64_t n = qn_words(units, text.length);
        g_count.stringValue = n == 1 ? @"1 word" : [NSString stringWithFormat:@"%@ words", [NSNumberFormatter localizedStringFromNumber:@(n) numberStyle:NSNumberFormatterDecimalStyle]];
    }
    free(units);
}

// Waits while an input method composes: changing attributes then would end the composition.
static void restyle_changed(void) {
    if (g_changed.location == NSNotFound || qn_editor.hasMarkedText) return;
    uint64_t start = qn_timing ? qn_now() : 0;
    NSRange range = g_changed;
    g_changed.location = NSNotFound;
    // One more, because a typed Return also makes a new paragraph out of what follows it.
    range.length++;
    restyle(range);
    update_active(true);
    update_labels();
    if (qn_timing) [qn_style_ns addObject:@(qn_now() - start)];
}

// ---- Fades

static void fade(NSView *view, CGFloat alpha) {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) { view.alphaValue = alpha; return; }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *c) { c.duration = qn_fade; view.animator.alphaValue = alpha; }];
}

// A disabled icon in the title bar, dim until the pointer is on it: two images, of which the bright one fades in.
@interface QNIcon : NSButton
@property NSImageView *bright;
@end
@implementation QNIcon
- (instancetype)initWithSymbol:(NSString *)symbol label:(NSString *)label {
    self = [super initWithFrame:NSMakeRect(0, 0, 28, 28)];
    NSImage *image = [[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:label]
        imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:14 weight:NSFontWeightMedium]];
    self.bordered = NO;
    self.imagePosition = NSImageOnly;
    self.image = image;
    ((NSButtonCell *)self.cell).imageDimsWhenDisabled = NO;
    self.contentTintColor = qn_color(QNDim);
    self.enabled = NO;
    self.toolTip = [label stringByAppendingString:@" (not in this test)"];
    self.accessibilityLabel = label;
    self.bright = [[NSImageView alloc] initWithFrame:self.bounds];
    self.bright.image = image;
    self.bright.contentTintColor = qn_color(QNText);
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
@interface QNSurface : NSView
@end
@implementation QNSurface
- (BOOL)isFlipped { return YES; }
- (BOOL)isOpaque { return YES; }
- (void)drawRect:(NSRect)r { [qn_color(QNBack) set]; NSRectFill(r); }
- (void)setInside:(bool)yes {
    if (yes == g_inside) return;
    g_inside = yes;
    if (yes) update_labels();
    fade(g_count, yes);
}
- (void)mouseEntered:(NSEvent *)e { [self setInside:true]; }
- (void)mouseExited:(NSEvent *)e { [self setInside:false]; }
- (void)resizeSubviewsWithOldSize:(NSSize)old { [self place]; }
- (void)place {
    CGFloat w = NSWidth(self.bounds), h = NSHeight(self.bounds);
    g_scroll.frame = NSMakeRect(0, qn_space.header, w, h - qn_space.header - qn_space.footer);
    g_title.frame = NSMakeRect(92, round((qn_space.header - 16) / 2), w - 184, 16);
    g_count.frame = NSMakeRect(60, h - qn_space.footer + round((qn_space.footer - 16) / 2), w - 120, 16);
}
@end

static NSTextField *label(CGFloat size, NSFontWeight weight) {
    NSTextField *l = [NSTextField labelWithString:@""];
    l.font = qn_ui_font(size, weight);
    l.textColor = qn_color(QNDim);
    l.alignment = NSTextAlignmentCenter;
    l.lineBreakMode = NSLineBreakByTruncatingTail;
    return l;
}

// ---- Text view

@interface QNTextView : NSTextView
@end
@implementation QNTextView
- (void)keyDown:(NSEvent *)e {
    uint64_t start = qn_timing ? qn_now() : 0;
    [super keyDown:e];
    if (!qn_timing) return;
    // With the layout and the drawing that the key caused.
    [self displayIfNeeded];
    [qn_key_ns addObject:@(qn_now() - start)];
}
- (void)unmarkText { [super unmarkText]; restyle_changed(); }

// AppKit moves the cursor over glyphs, so it would skip marks that have none. For the time of a sideways move the
// lines around both ends of the selection show their marks. Nothing is drawn in between.
- (void)doCommandBySelector:(SEL)command {
    NSString *name = NSStringFromSelector(command);
    bool sideways = [name hasPrefix:@"move"] && ([name containsString:@"Left"] || [name containsString:@"Right"] || [name containsString:@"ward"]);
    if (!sideways || self.hasMarkedText || !g_storage.length) { [super doCommandBySelector:command]; return; }
    NSRange s = self.selectedRange, start = [self around:s.location], end = [self around:NSMaxRange(s)];
    g_layout.peek = start;
    g_layout.peek_end = end;
    show_again(start);
    if (!NSEqualRanges(start, end)) show_again(end);
    // AppKit does not wait for the layout here, and would take the cursor to the end of the next line.
    [g_layout ensureLayoutForCharacterRange:start];
    [g_layout ensureLayoutForCharacterRange:end];
    g_moving = true;
    [super doCommandBySelector:command];
    g_moving = false;
    g_layout.peek = g_layout.peek_end = NSMakeRange(0, 0);
    show_again(start);
    if (!NSEqualRanges(start, end)) show_again(end);
    update_active(false);
}

// The paragraph at `at` and its neighbours, up to the nearest ones with a word, because a word move can go that far.
- (NSRange)around:(NSUInteger)at {
    NSString *text = self.string;
    NSCharacterSet *letters = NSCharacterSet.alphanumericCharacterSet;
    NSRange all = [text paragraphRangeForRange:NSMakeRange(at, 0)];
    for (int i = 0; i < 20 && all.location > 0; i++) {
        NSRange one = [text paragraphRangeForRange:NSMakeRange(all.location - 1, 0)];
        all = NSUnionRange(all, one);
        if ([text rangeOfCharacterFromSet:letters options:0 range:one].length) break;
    }
    for (int i = 0; i < 20 && NSMaxRange(all) < text.length; i++) {
        NSRange one = [text paragraphRangeForRange:NSMakeRange(NSMaxRange(all), 0)];
        all = NSUnionRange(all, one);
        if ([text rangeOfCharacterFromSet:letters options:0 range:one].length) break;
    }
    return all;
}

// Centres the text in a wide window. The margin itself is in the paragraph styles, so that heading marks can hang in it.
- (void)setFrameSize:(NSSize)size {
    CGFloat side = MAX(0, floor((size.width - qn_space.text_width) / 2 - qn_space.margin));
    if (self.textContainerInset.width != side) self.textContainerInset = NSMakeSize(side, qn_space.top);
    [super setFrameSize:size];
}

// As high as the text and not as the line.
- (void)drawInsertionPointInRect:(NSRect)r color:(NSColor *)color turnedOn:(BOOL)on {
    CGFloat less = NSHeight(r) > 30 ? 8 : 3;
    r.origin.y += less / 2;
    r.size.height -= less;
    [super drawInsertionPointInRect:r color:color turnedOn:on];
}

- (void)toggleBox:(NSUInteger)c {
    NSRange r = NSMakeRange(c + 1, 1);
    NSString *to = [self.string characterAtIndex:r.location] == ' ' ? @"x" : @" ";
    if (![self shouldChangeTextInRange:r replacementString:to]) return;
    [self.textStorage replaceCharactersInRange:r withString:to];
    [self didChangeText];
}

- (bool)openLinkAt:(NSPoint)point {
    NSUInteger glyph = [g_layout glyphIndexForPoint:point inTextContainer:self.textContainer];
    if (!NSPointInRect(point, [g_layout boundingRectForGlyphRange:NSMakeRange(glyph, 1) inTextContainer:self.textContainer])) return false;
    NSUInteger at = [g_layout characterIndexForGlyphAtIndex:glyph];
    NSRange para = [self.string paragraphRangeForRange:NSMakeRange(at, 0)];
    unichar *units = malloc(para.length * sizeof *units);
    [self.string getCharacters:units range:para];
    uint64_t found = qn_code(line_at(at)) ? 0 : qn_address(units, para.length, at - para.location);
    free(units);
    if (!found) return false;
    NSURL *url = [NSURL URLWithString:[self.string substringWithRange:NSMakeRange(para.location + (found >> 32), found & 0xffffffff)]];
    if (url) [NSWorkspace.sharedWorkspace openURL:url];
    return true;
}

- (void)mouseDown:(NSEvent *)e {
    NSPoint point = [self convertPoint:e.locationInWindow fromView:nil], origin = self.textContainerOrigin;
    point.x -= origin.x;
    point.y -= origin.y;
    if (g_storage.length) {
        NSUInteger box = [g_layout boxAt:point];
        if (box != NSNotFound) { [self toggleBox:box]; return; }
        if (e.modifierFlags & NSEventModifierFlagCommand && [self openLinkAt:point]) return;
    }
    // Returns when the button is up. Until then marks stay as they are, so that the text does not move under the pointer.
    g_tracking = true;
    [super mouseDown:e];
    g_tracking = false;
    update_active(false);
}
@end

@interface QNPanel : NSPanel
@end
@implementation QNPanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (void)cancelOperation:(id)sender { qn_push(QN_HIDE, qn_now()); }
@end

@interface QNEditor : NSObject <NSWindowDelegate, NSTextViewDelegate, NSTextStorageDelegate>
@end
@implementation QNEditor
- (void)textStorage:(NSTextStorage *)storage didProcessEditing:(NSTextStorageEditActions)mask range:(NSRange)range changeInLength:(NSInteger)delta {
    if (!(mask & NSTextStorageEditedCharacters)) return;
    g_changed = g_changed.location == NSNotFound ? range : NSUnionRange(g_changed, range);
}
- (void)textDidChange:(NSNotification *)note {
    restyle_changed();
    qn_push(QN_EDITED, qn_now());
}
- (void)textViewDidChangeSelection:(NSNotification *)note {
    // After an edit, `textDidChange` styles the text first.
    if (g_changed.location == NSNotFound) update_active(false);
}
- (NSDictionary *)textView:(NSTextView *)view shouldChangeTypingAttributes:(NSDictionary *)old toAttributes:(NSDictionary *)new { return typing(); }
- (BOOL)textView:(NSTextView *)view doCommandBySelector:(SEL)command {
    if (command != @selector(cancelOperation:)) return NO;
    qn_push(QN_HIDE, qn_now());
    return YES;
}
- (BOOL)windowShouldClose:(NSWindow *)window { qn_push(QN_HIDE, qn_now()); return NO; }
- (void)windowDidChangeOcclusionState:(NSNotification *)note {
    if (qn_panel.occlusionState & NSWindowOcclusionStateVisible) qn_push(QN_VISIBLE, qn_now());
}
@end
static QNEditor *g_delegate;

// The Edit menu carries the usual key equivalents to the text view.
static void make_menu(void) {
    NSMenu *bar = [NSMenu new], *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(pasteAsPlainText:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [bar addItem:[NSMenuItem new]];
    [bar addItem:[NSMenuItem new]];
    bar.itemArray[1].submenu = edit;
    NSApp.mainMenu = bar;
}

static void make_window(NSRect frame) {
    // No NSWindowStyleMaskMiniaturizable: this app has no Dock icon, so a minimised panel would be hard to get back.
    qn_panel = [[QNPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:YES];
    qn_panel.titlebarAppearsTransparent = YES;
    qn_panel.titleVisibility = NSWindowTitleHidden;
    qn_panel.backgroundColor = qn_color(QNBack);
    qn_panel.minSize = NSMakeSize(380, 260);
    qn_panel.level = NSFloatingWindowLevel;
    qn_panel.releasedWhenClosed = NO;
    qn_panel.hidesOnDeactivate = NO;
    qn_panel.animationBehavior = NSWindowAnimationBehaviorNone;
    qn_panel.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
    // An empty toolbar makes the title bar as high as the header, which also centres the three window buttons in it.
    qn_panel.toolbar = [[NSToolbar alloc] initWithIdentifier:@"empty"];
    qn_panel.toolbarStyle = NSWindowToolbarStyleUnifiedCompact;
    qn_panel.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;

    NSView *icons = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 68, qn_space.header)];
    CGFloat x = 0;
    for (QNIcon *icon in @[[[QNIcon alloc] initWithSymbol:@"plus" label:@"New note"], [[QNIcon alloc] initWithSymbol:@"line.3.horizontal" label:@"Note list"]]) {
        icon.frameOrigin = NSMakePoint(x, (qn_space.header - 28) / 2 + 1);
        x += 30;
        [icons addSubview:icon];
    }
    NSTitlebarAccessoryViewController *right = [NSTitlebarAccessoryViewController new];
    right.view = icons;
    right.layoutAttribute = NSLayoutAttributeTrailing;
    [qn_panel addTitlebarAccessoryViewController:right];
}

// `view` is what `qn_view` wrote: the selection, the scroll position and the window frame.
void qn_load(const uint8_t *text, size_t len, const uint8_t *view, size_t view_len) {
    @autoreleasepool {
        NSRect frame = NSMakeRect(0, 0, 560, 400);
        make_window(frame);
        g_delegate = [QNEditor new];
        QNSurface *surface = [[QNSurface alloc] initWithFrame:frame];
        g_scroll = [[NSScrollView alloc] initWithFrame:frame];
        g_scroll.hasVerticalScroller = YES;
        g_scroll.scrollerStyle = NSScrollerStyleOverlay;
        g_scroll.autohidesScrollers = YES;
        g_scroll.drawsBackground = NO;
        g_scroll.automaticallyAdjustsContentInsets = NO;
        g_title = label(13, NSFontWeightMedium);
        g_count = label(12, NSFontWeightRegular);
        g_count.alphaValue = 0;

        g_storage = [NSTextStorage new];
        g_layout = [QNLayout new];
        g_layout.delegate = g_layout;
        NSTextContainer *box = [[NSTextContainer alloc] initWithSize:NSMakeSize(560, CGFLOAT_MAX)];
        box.widthTracksTextView = YES;
        box.lineFragmentPadding = 0;
        [g_storage addLayoutManager:g_layout];
        [g_layout addTextContainer:box];
        qn_editor = [[QNTextView alloc] initWithFrame:NSMakeRect(0, 0, 560, 328) textContainer:box];
        qn_editor.maxSize = NSMakeSize(CGFLOAT_MAX, CGFLOAT_MAX);
        qn_editor.verticallyResizable = YES;
        qn_editor.autoresizingMask = NSViewWidthSizable;
        qn_editor.textContainerInset = NSMakeSize(0, qn_space.top);
        qn_editor.richText = NO;
        qn_editor.allowsUndo = YES;
        qn_editor.drawsBackground = NO;
        qn_editor.insertionPointColor = qn_color(QNAccent);
        qn_editor.selectedTextAttributes = @{NSBackgroundColorAttributeName: qn_color(QNSelection)};
        qn_editor.automaticQuoteSubstitutionEnabled = NO;
        qn_editor.automaticDashSubstitutionEnabled = NO;
        qn_editor.automaticTextReplacementEnabled = NO;
        qn_editor.automaticSpellingCorrectionEnabled = NO;
        g_scroll.documentView = qn_editor;
        [surface addSubview:g_scroll];
        [surface addSubview:g_title];
        [surface addSubview:g_count];
        [surface addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
            options:NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect owner:surface userInfo:nil]];
        qn_panel.contentView = surface;
        [surface place];
        qn_panel.initialFirstResponder = qn_editor;
        qn_panel.delegate = g_delegate;
        make_menu();

        NSString *body = [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
        qn_editor.string = body;
        restyle(NSMakeRange(0, body.length));
        g_changed.location = NSNotFound;
        g_storage.delegate = g_delegate;
        qn_editor.delegate = g_delegate;

        NSString *was = [[NSString alloc] initWithBytes:view length:view_len encoding:NSUTF8StringEncoding];
        unsigned long at = 0, n = 0;
        double scroll = 0, x, y, w, h;
        int got = sscanf(was.UTF8String, "%lu,%lu,%lf,%lf,%lf,%lf,%lf", &at, &n, &scroll, &x, &y, &w, &h);
        if (got == 7) [qn_panel setFrame:NSMakeRect(x, y, w, h) display:NO]; else [qn_panel center];
        qn_editor.selectedRange = got >= 2 && at + n <= body.length ? NSMakeRange(at, n) : NSMakeRange(0, 0);
        update_active(false);
        update_labels();
        [g_layout ensureLayoutForTextContainer:box];
        [qn_editor sizeToFit];
        [g_scroll.contentView scrollToPoint:NSMakePoint(0, scroll)];
        [g_scroll reflectScrolledClipView:g_scroll.contentView];
    }
}

uint64_t qn_view(uint8_t *out, size_t cap) {
    if (!qn_panel) return 0;
    NSRange r = qn_editor.selectedRange;
    NSRect f = qn_panel.frame;
    char text[256];
    size_t n = (size_t)snprintf(text, sizeof text, "%lu,%lu,%.1f,%.0f,%.0f,%.0f,%.0f", r.location, r.length,
        g_scroll.contentView.bounds.origin.y, f.origin.x, f.origin.y, f.size.width, f.size.height);
    if (n <= cap) memcpy(out, text, n);
    return n;
}

void qn_show(void) {
    @autoreleasepool {
        [qn_panel makeKeyAndOrderFront:nil];
        [qn_panel orderFrontRegardless];
        // The pointer may be there already.
        [(QNSurface *)qn_panel.contentView setInside:NSPointInRect(NSEvent.mouseLocation, qn_panel.frame)];
        [qn_panel displayIfNeeded];
        [CATransaction flush];
    }
}

void qn_hide(void) {
    @autoreleasepool {
        // Keeps what an input method was composing.
        if (qn_editor.hasMarkedText) {
            [qn_editor unmarkText];
            [qn_editor.inputContext discardMarkedText];
        }
        [qn_panel orderOut:nil];
        g_inside = false;
        g_count.alphaValue = 0;
    }
}
