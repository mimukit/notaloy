// Only in the test build: a trace on stderr, and commands from the FIFO that NOTALOY_CONTROL names, one for each line.
// Key and mouse events go into this app's own queue, which needs no Accessibility permission and cannot reach another
// app. Nothing here writes text of the note to the trace.
#import "bridge.h"
#import <Carbon/Carbon.h>
#import <objc/runtime.h>

bool nt_tracing(void) { return true; }
void nt_trace(const uint8_t *text, size_t len) {
    fprintf(stderr, "mono_ns=%llu pid=%d cpu_ns=%llu %.*s\n", nt_now(), getpid(), clock_gettime_nsec_np(CLOCK_PROCESS_CPUTIME_ID), (int)len, text);
}

// How long the styling after a key takes, and the whole key with its layout and drawing.
static NSMutableArray<NSNumber *> *g_style_ns, *g_key_ns;

@interface NTTextView (Timing)
@end
@implementation NTTextView (Timing)
- (void)timedKeyDown:(NSEvent *)e {
    uint64_t start = nt_now();
    [self timedKeyDown:e];
    [self displayIfNeeded];
    [g_key_ns addObject:@(nt_now() - start)];
}
- (void)timedStyleChanges {
    uint64_t start = nt_now();
    NSUInteger before = nt_restyles;
    [self timedStyleChanges];
    if (nt_restyles > before) [g_style_ns addObject:@(nt_now() - start)];
}
@end

// Puts the timed methods around the real ones.
static void start_timing(void) {
    if (!g_key_ns) {
        // NTTextView has no keyDown: of its own.
        Method key = class_getInstanceMethod(NSTextView.class, @selector(keyDown:));
        class_addMethod(NTTextView.class, @selector(keyDown:), method_getImplementation(key), method_getTypeEncoding(key));
        method_exchangeImplementations(class_getInstanceMethod(NTTextView.class, @selector(keyDown:)), class_getInstanceMethod(NTTextView.class, @selector(timedKeyDown:)));
        method_exchangeImplementations(class_getInstanceMethod(NTTextView.class, @selector(styleChanges)), class_getInstanceMethod(NTTextView.class, @selector(timedStyleChanges)));
    }
    g_style_ns = [NSMutableArray new];
    g_key_ns = [NSMutableArray new];
}

static const char *KEYS = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\t `";
static const char *SHIFTED = "ASDFHGZXCV\0BQWERYT!@#$^%+(&_*)}OU{IP\0LJ\"K:|<?NM>\t ~";

static void key(unsigned short code, NSString *chars, NSEventModifierFlags flags) {
    for (int up = 0; up < 2; up++)
        [NSApp postEvent:[NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:flags
            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:nt_panel.windowNumber context:nil
            characters:chars charactersIgnoringModifiers:chars isARepeat:NO keyCode:code] atStart:NO];
}

static void type(unichar c, NSEventModifierFlags flags) {
    NSString *chars = [NSString stringWithCharacters:&c length:1];
    if (c == '\n') { key(kVK_Return, @"\r", flags); return; }
    for (unsigned short i = 0; i < 51; i++) {
        if (KEYS[i] == c) { key(i, chars, flags); return; }
        if (SHIFTED[i] == c) { key(i, chars, flags | NSEventModifierFlagShift); return; }
    }
    fprintf(stderr, "control: no key for U+%04X\n", c);
}

// The footer has the word count or a notice, never text of the note.
static NSTextField *footer(void) { return (NSTextField *)nt_panel.contentView.subviews.lastObject; }

static void probe(void) {
    NSMutableString *fonts = [NSMutableString new];
    [nt_editor.textStorage enumerateAttribute:NSFontAttributeName inRange:NSMakeRange(0, nt_editor.string.length) options:0
        usingBlock:^(NSFont *font, NSRange r, BOOL *stop) {
            if (fonts.length < 400) [fonts appendFormat:@" %lu+%lu:%@/%.0f", r.location, r.length, font.fontName, font.pointSize];
        }];
    fprintf(stderr, "probe pid=%d panel=%d text_view=%d key=%d selected=%lu+%lu scroll=%.1f active=%lu+%lu length=%lu marked=%d restyles=%llu restyled=%lu+%lu undo=%d windows=%lu editable=%d footer=\"%s\"/%.0f fonts=%s\n",
        getpid(), nt_panel != nil, nt_editor != nil, nt_panel.keyWindow, nt_editor.selectedRange.location, nt_editor.selectedRange.length,
        nt_editor.enclosingScrollView.contentView.bounds.origin.y, ((NTLayout *)nt_editor.layoutManager).active.location, ((NTLayout *)nt_editor.layoutManager).active.length, nt_editor.string.length, nt_editor.hasMarkedText,
        nt_restyles, nt_restyled.location, nt_restyled.length, nt_editor.undoManager.canUndo, NSApp.windows.count, nt_editor.editable, footer().stringValue.UTF8String ?: "", footer().alphaValue, fonts.UTF8String);
}

// A point just inside the left edge of a character, from the cursor positions of its line. The rectangle of a glyph is
// no use here: TextKit 1 gives one that is too wide for Bangla.
static NSPoint point_of(NSUInteger c) {
    NSLayoutManager *layout = nt_editor.layoutManager;
    NSRect line = [layout lineFragmentRectForGlyphAtIndex:[layout glyphIndexForCharacterAtIndex:c] effectiveRange:NULL];
    NSUInteger n = [layout getLineFragmentInsertionPointsForCharacterAtIndex:c alternatePositions:NO inDisplayOrder:NO positions:NULL characterIndexes:NULL];
    CGFloat x[n + 1];
    NSUInteger at[n + 1], i = 0;
    [layout getLineFragmentInsertionPointsForCharacterAtIndex:c alternatePositions:NO inDisplayOrder:NO positions:x characterIndexes:at];
    while (i + 1 < n && at[i] < c) i++;
    // Hidden marks share one place with the character after them.
    CGFloat width = 4;
    for (NSUInteger j = i + 1; j < n; j++) if (x[j] > x[i] + 0.01) { width = x[j] - x[i]; break; }
    NSPoint o = nt_editor.textContainerOrigin;
    return [nt_editor convertPoint:NSMakePoint(x[i] + MIN(2, width * 0.3) + o.x, NSMidY(line) + o.y) toView:nil];
}
static void mouse(NSEventType kind, NSPoint p, NSEventModifierFlags flags) {
    [NSApp postEvent:[NSEvent mouseEventWithType:kind location:p modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
        windowNumber:nt_panel.windowNumber context:nil eventNumber:0 clickCount:1 pressure:kind == NSEventTypeLeftMouseUp ? 0 : 1] atStart:NO];
}
// Presses at character `from`, moves to `to` and releases there, through the app's own event queue.
static void drag(NSUInteger from, NSUInteger to, NSEventModifierFlags flags) {
    if (MAX(from, to) >= nt_editor.string.length) return;
    [nt_editor scrollRangeToVisible:NSMakeRange(from, 1)];
    mouse(NSEventTypeLeftMouseDown, point_of(from), flags);
    if (to != from) mouse(NSEventTypeLeftMouseDragged, point_of(to), flags);
    mouse(NSEventTypeLeftMouseUp, point_of(to), flags);
}

// Where a click just inside the left edge of each shown character puts the cursor.
static void hits(void) {
    NTLayout *layout = (NTLayout *)nt_editor.layoutManager;
    NSString *text = nt_editor.string;
    unsigned long n = 0, wrong = 0;
    for (NSUInteger c = 0; c < text.length; c = NSMaxRange([text rangeOfComposedCharacterSequenceAtIndex:c])) {
        NSUInteger glyph = [layout glyphIndexForCharacterAtIndex:c];
        if ([layout propertyForGlyphAtIndex:glyph] & (NSGlyphPropertyNull | NSGlyphPropertyControlCharacter)) continue;
        n++;
        NSUInteger at = [nt_editor characterIndexForInsertionAtPoint:[nt_editor convertPoint:point_of(c) fromView:nil]];
        if (at == c) continue;
        wrong++;
        fprintf(stderr, "hits %lu goes to %lu\n", c, at);
    }
    fprintf(stderr, "hits done n=%lu wrong=%lu\n", n, wrong);
}

// How long the app needs when the cursor goes from one line with marks to another.
static void line_moves(void) {
    NSMutableArray *all = [NSMutableArray new];
    for (int i = 0; i < 60; i++) {
        uint64_t start = nt_now();
        [nt_editor doCommandBySelector:i < 30 ? @selector(moveDown:) : @selector(moveUp:)];
        [nt_editor displayIfNeeded];
        [all addObject:@(nt_now() - start)];
    }
    extern void nt_report(NSString *, NSArray *);
    nt_report(@"moving one line", all);
}

// Runs the movement commands over the whole note here and in a plain NSTextView with the same text, and compares each step.
static void compare(void) {
    NSString *text = [nt_editor.string copy];
    NSTextView *plain = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 100000, 1000)];
    plain.richText = NO;
    // The same fonts, because AppKit finds words differently in a fixed-pitch font. Its own layout manager hides nothing.
    [plain.textStorage setAttributedString:nt_editor.textStorage];
    const struct { SEL command; bool back; } moves[] = {
        {@selector(moveRight:), false}, {@selector(moveLeft:), true}, {@selector(moveWordRight:), false}, {@selector(moveWordLeft:), true},
        {@selector(moveRightAndModifySelection:), false}, {@selector(moveLeftAndModifySelection:), true},
        {@selector(moveWordRightAndModifySelection:), false}, {@selector(moveWordLeftAndModifySelection:), true},
        {@selector(moveToEndOfParagraph:), false}, {@selector(moveToBeginningOfParagraph:), true},
    };
    for (size_t m = 0; m < sizeof moves / sizeof *moves; m++) {
        unsigned long steps = 0, wrong = 0, extra = 0;
        NSRange start = NSMakeRange(moves[m].back ? text.length : 0, 0), last = {NSNotFound, 0};
        nt_editor.selectedRange = plain.selectedRange = start;
        while (steps < 5000) {
            NSRange before = nt_editor.selectedRange;
            [nt_editor doCommandBySelector:moves[m].command];
            [plain doCommandBySelector:moves[m].command];
            if (NSEqualRanges(plain.selectedRange, last)) break;
            last = plain.selectedRange;
            steps++;
            // Word moves may stop once more at a mark, also with hiding off. They must still reach every stop of the plain view.
            for (int i = 0; i < 4 && strstr(sel_getName(moves[m].command), "Word") && !NSEqualRanges(nt_editor.selectedRange, last); i++) {
                extra++;
                [nt_editor doCommandBySelector:moves[m].command];
            }
            if (!NSEqualRanges(nt_editor.selectedRange, last)) {
                if (!wrong++) fprintf(stderr, "compare first difference %s here=%lu+%lu plain=%lu+%lu\n", sel_getName(moves[m].command),
                    nt_editor.selectedRange.location, nt_editor.selectedRange.length, last.location, last.length);
                fprintf(stderr, "compare difference %s from %lu to %lu, plain to %lu\n", sel_getName(moves[m].command), before.location + before.length, NSMaxRange(nt_editor.selectedRange), NSMaxRange(last));
                nt_editor.selectedRange = last;
            }
        }
        fprintf(stderr, "compare %s steps=%lu extra_stops=%lu wrong=%lu\n", sel_getName(moves[m].command), steps, extra, wrong);
    }
    // Down and up depend on where lines wrap. They must reach every paragraph and never stick.
    for (int up = 0; up < 2; up++) {
        NSMutableIndexSet *seen = [NSMutableIndexSet new];
        NSUInteger at = up ? text.length : 0;
        unsigned long steps = 0, paragraphs = 0;
        nt_editor.selectedRange = NSMakeRange(at, 0);
        for (;; steps++) {
            [seen addIndex:[text paragraphRangeForRange:NSMakeRange(at, 0)].location];
            [nt_editor doCommandBySelector:up ? @selector(moveUp:) : @selector(moveDown:)];
            NSUInteger now = nt_editor.selectedRange.location;
            if (up ? now >= at : now <= at) break;
            at = now;
        }
        for (NSUInteger p = 0; p < text.length; p = NSMaxRange([text paragraphRangeForRange:NSMakeRange(p, 0)])) paragraphs++;
        [seen removeIndex:text.length];
        fprintf(stderr, "compare %s steps=%lu paragraphs=%lu of %lu\n", up ? "moveUp:" : "moveDown:", steps, seen.count, paragraphs);
    }
    fprintf(stderr, "compare done same_text=%d\n", [text isEqual:nt_editor.string]);
}

void nt_report(NSString *name, NSArray<NSNumber *> *all) {
    if (!all.count) return;
    NSArray<NSNumber *> *s = [all sortedArrayUsingSelector:@selector(compare:)];
    double median = (s[(s.count - 1) / 2].doubleValue + s[s.count / 2].doubleValue) / 2;
    fprintf(stderr, "timing %s n=%lu median_us=%.0f max_us=%.0f\n", name.UTF8String, s.count, median / 1e3, s.lastObject.doubleValue / 1e3);
}

// Puts the cursor in every paragraph and reports what its marks move: its height, the scroll position, and the text of its first line.
static void jumps(void) {
    NTLayout *layout = (NTLayout *)nt_editor.layoutManager;
    NSString *text = nt_editor.string;
    NSClipView *clip = nt_editor.enclosingScrollView.contentView;
    unsigned long n = 0, tall = 0, scrolled = 0, y_moved = 0;
    for (NSUInteger at = 0; at < text.length; n++) {
        NSRange para = [text paragraphRangeForRange:NSMakeRange(at, 0)];
        NSRect (^box)(void) = ^NSRect { return [layout boundingRectForGlyphRange:[layout glyphRangeForCharacterRange:para actualCharacterRange:NULL] inTextContainer:nt_editor.textContainer]; };
        // Away first, to a paragraph that is not next to it.
        nt_editor.selectedRange = NSMakeRange(at > text.length / 2 ? 0 : text.length, 0);
        [nt_editor scrollRangeToVisible:para];
        CGFloat y = clip.bounds.origin.y;
        NSRect before = box();
        nt_editor.selectedRange = NSMakeRange(at, 0);
        NSRect after = box();
        if (fabs(NSHeight(after) - NSHeight(before)) > 0.5) { tall++; fprintf(stderr, "jump height %+.0f at %lu\n", NSHeight(after) - NSHeight(before), at); }
        if (fabs(NSMinY(after) - NSMinY(before)) > 0.5) y_moved++;
        if (fabs(clip.bounds.origin.y - y) > 0.5) { scrolled++; fprintf(stderr, "jump scroll %+.1f at %lu\n", clip.bounds.origin.y - y, at); }
        at = NSMaxRange(para);
    }
    fprintf(stderr, "jumps paragraphs=%lu height=%lu top_moved=%lu scrolled=%lu\n", n, tall, y_moved, scrolled);
}

static void run(NSString *line) {
    NSRange space = [line rangeOfString:@" "];
    NSString *name = space.length ? [line substringToIndex:space.location] : line;
    NSString *rest = space.length ? [line substringFromIndex:NSMaxRange(space)] : @"";
    rest = [rest stringByReplacingOccurrencesOfString:@"\\n" withString:@"\n"];
    if ([name isEqual:@"hotkey"]) {
        // The same Carbon event that the window server's key press becomes, sent to the same handler.
        EventRef event;
        CreateEvent(NULL, kEventClassKeyboard, kEventHotKeyPressed, GetCurrentEventTime(), kEventAttributeNone, &event);
        SendEventToEventTarget(event, GetApplicationEventTarget());
        ReleaseEvent(event);
    } else if ([name isEqual:@"type"]) {
        for (NSUInteger i = 0; i < rest.length; i++) type([rest characterAtIndex:i], 0);
    } else if ([name isEqual:@"cmd"] && rest.length) {
        type([rest characterAtIndex:0], NSEventModifierFlagCommand);
    } else if ([name isEqual:@"esc"]) {
        key(kVK_Escape, @"\x1b", 0);
    } else if ([name isEqual:@"end"]) {
        unichar down = NSDownArrowFunctionKey;
        key(kVK_DownArrow, [NSString stringWithCharacters:&down length:1], NSEventModifierFlagCommand | NSEventModifierFlagFunction | NSEventModifierFlagNumericPad);
    } else if ([name isEqual:@"mark"]) {
        [nt_editor setMarkedText:rest selectedRange:NSMakeRange(rest.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
    } else if ([name isEqual:@"commit"]) {
        [nt_editor insertText:rest replacementRange:NSMakeRange(NSNotFound, 0)];
    } else if ([name isEqual:@"select"]) {
        if ((NSUInteger)rest.integerValue <= nt_editor.string.length) nt_editor.selectedRange = NSMakeRange((NSUInteger)rest.integerValue, 0);
    } else if ([name isEqual:@"probe"]) {
        probe();
    } else if ([name isEqual:@"click"]) {
        drag((NSUInteger)rest.integerValue, (NSUInteger)rest.integerValue, 0);
    } else if ([name isEqual:@"drag"]) {
        NSArray<NSString *> *ends = [rest componentsSeparatedByString:@" "];
        drag((NSUInteger)ends[0].integerValue, (NSUInteger)ends[1].integerValue, 0);
    } else if ([name isEqual:@"arrow"]) {
        // For example `arrow shift option right`.
        NSEventModifierFlags flags = NSEventModifierFlagFunction | NSEventModifierFlagNumericPad;
        if ([rest containsString:@"shift"]) flags |= NSEventModifierFlagShift;
        if ([rest containsString:@"option"]) flags |= NSEventModifierFlagOption;
        bool left = [rest hasSuffix:@"left"], right = [rest hasSuffix:@"right"], up = [rest hasSuffix:@"up"];
        unichar c = left ? NSLeftArrowFunctionKey : right ? NSRightArrowFunctionKey : up ? NSUpArrowFunctionKey : NSDownArrowFunctionKey;
        key(left ? kVK_LeftArrow : right ? kVK_RightArrow : up ? kVK_UpArrow : kVK_DownArrow, [NSString stringWithCharacters:&c length:1], flags);
    } else if ([name isEqual:@"delete"]) {
        key(kVK_Delete, @"\x7f", 0);
    } else if ([name isEqual:@"scroll"]) {
        [nt_editor scrollPoint:NSMakePoint(0, rest.doubleValue)];
    } else if ([name isEqual:@"hits"]) {
        hits();
    } else if ([name isEqual:@"linemoves"]) {
        line_moves();
    } else if ([name isEqual:@"compare"]) {
        compare();
    } else if ([name isEqual:@"timing"]) {
        nt_report([rest stringByAppendingString:@"/style"], g_style_ns);
        nt_report([rest stringByAppendingString:@"/keystroke"], g_key_ns);
        start_timing();
    } else if ([name isEqual:@"jumps"]) {
        jumps();
    } else if ([name isEqual:@"hover"]) {
        if ([rest isEqual:@"1"]) [nt_panel.contentView mouseEntered:NSApp.currentEvent]; else [nt_panel.contentView mouseExited:NSApp.currentEvent];
    } else if ([name isEqual:@"look"]) {
        nt_panel.appearance = [rest isEqual:@"auto"] ? nil : [NSAppearance appearanceNamed:[rest isEqual:@"dark"] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    } else if ([name isEqual:@"shot"]) {
        // The app draws its own window into an image, so this needs no Screen Recording permission.
        NSView *whole = nt_panel.contentView.superview;
        NSRect r = whole.bounds;
        NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:(NSInteger)NSWidth(r) * 2 pixelsHigh:(NSInteger)NSHeight(r) * 2
            bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        image = [image bitmapImageRepByRetaggingWithColorSpace:NSColorSpace.sRGBColorSpace];
        image.size = r.size;
        [whole cacheDisplayInRect:r toBitmapImageRep:image];
        bool ok = [[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:rest atomically:YES];
        fprintf(stderr, "shot ok=%d %s\n", ok, rest.UTF8String);
    } else if ([name isEqual:@"size"]) {
        NSArray *wh = [rest componentsSeparatedByString:@"x"];
        [nt_panel setContentSize:NSMakeSize([wh[0] doubleValue], [wh[1] doubleValue])];
    } else if ([name isEqual:@"quit"]) {
        nt_push(NT_QUIT, nt_now());
    }
}

static void read_commands(const char *name) {
    static dispatch_source_t source;
    static NSMutableData *pending;
    // Read and write, so that the FIFO never reports an end when a writer closes it.
    int fd = open(name, O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) { fprintf(stderr, "control: cannot open the FIFO\n"); return; }
    pending = [NSMutableData new];
    source = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, (uintptr_t)fd, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(source, ^{
        char bytes[4096];
        ssize_t n;
        while ((n = read(fd, bytes, sizeof bytes)) > 0) [pending appendBytes:bytes length:(NSUInteger)n];
        const char *start = pending.bytes, *line_end;
        size_t used = 0;
        while ((line_end = memchr(start + used, '\n', pending.length - used))) {
            size_t n = (size_t)(line_end - start) - used;
            run([[NSString alloc] initWithBytes:start + used length:n encoding:NSUTF8StringEncoding]);
            used += n + 1;
        }
        [pending replaceBytesInRange:NSMakeRange(0, used) withBytes:NULL length:0];
    });
    dispatch_resume(source);
}

void nt_test_start(void) {
    // The test build must never open the real notes.
    if (![NSProcessInfo.processInfo.arguments containsObject:@"--notes"]) {
        fprintf(stderr, "the test build needs --notes\n");
        exit(3);
    }
    const char *fifo = getenv("NOTALOY_CONTROL");
    if (fifo) read_commands(fifo);
}
